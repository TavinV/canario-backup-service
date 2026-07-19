const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { google } = require("googleapis");
const {
  contarRegistrosPorTabela,
  buscarContagemUltimoBackupSucesso,
  compararComAnterior,
  registrarBackup,
} = require("./backupLogsService");

/**
 * Backup do PostgreSQL (canario) com upload para o Google Drive.
 *
 * Fluxo:
 * 1. Gera um dump via `pg_dump` (formato custom, comprimido) num arquivo temporário
 * 2. Envia o arquivo para uma pasta no Google Drive
 * 3. Remove o arquivo local após upload bem-sucedido
 * 4. Aplica retenção: apaga backups no Drive mais antigos que BACKUP_RETENTION_DIAS
 * 5. Conta as linhas de todas as tabelas (snapshot pós-dump), compara com o
 *    último backup bem-sucedido e grava tudo em backup_logs
 *
 * Configuração via variáveis de ambiente:
 * - DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME → conexão usada pelo pg_dump e pela contagem
 * - PG_DUMP_PATH → caminho completo do pg_dump, se não estiver no PATH
 * - GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET / GOOGLE_OAUTH_REFRESH_TOKEN
 *   → autenticação Drive via conta pessoal (recomendado, ver scripts/googleOAuthSetup.js)
 * - GOOGLE_SERVICE_ACCOUNT_KEY_JSON → alternativa via Service Account, JSON em uma linha só
 *   (só funciona se a pasta destino for uma Shared Drive do Workspace)
 * - GOOGLE_DRIVE_BACKUP_FOLDER_ID → ID da pasta no Drive onde os backups serão salvos
 * - BACKUP_RETENTION_DIAS → dias de retenção no Drive (padrão: 30)
 */

function montarNomeArquivo() {
  const agora = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const timestamp =
    `${agora.getFullYear()}-${pad(agora.getMonth() + 1)}-${pad(agora.getDate())}` +
    `_${pad(agora.getHours())}${pad(agora.getMinutes())}${pad(agora.getSeconds())}`;
  return `canario_backup_${timestamp}.dump`;
}

function executarPgDump(destino) {
  return new Promise((resolve, reject) => {
    const args = [
      "-h", process.env.DB_HOST,
      "-p", String(process.env.DB_PORT || 5432),
      "-U", process.env.DB_USER || "postgres",
      "-d", process.env.DB_NAME || "canario",
      "-Fc", // formato custom (comprimido, restaurável com pg_restore)
      "-f", destino,
    ];

    const env = { ...process.env, PGPASSWORD: String(process.env.DB_PASSWORD || "") };
    const pgDumpBin = process.env.PG_DUMP_PATH || "pg_dump";
    const processo = spawn(pgDumpBin, args, { env });

    let stderr = "";
    processo.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    processo.on("error", (err) => {
      reject(new Error(`Falha ao iniciar pg_dump (verifique se está instalado no PATH, ou defina PG_DUMP_PATH): ${err.message}`));
    });

    processo.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`pg_dump encerrou com código ${code}: ${stderr}`));
      }
    });
  });
}

/**
 * Monta o cliente autenticado do Drive.
 * Prioriza OAuth com conta pessoal (GOOGLE_OAUTH_*) — necessário porque service
 * accounts não têm quota própria de armazenamento em pastas normais do Drive
 * (só funcionam com Shared Drive/Workspace). Cai para Service Account (via
 * GOOGLE_SERVICE_ACCOUNT_KEY_JSON) se OAuth não estiver configurado.
 */
function obterClienteDrive() {
  if (process.env.GOOGLE_OAUTH_REFRESH_TOKEN) {
    const oAuth2Client = new google.auth.OAuth2(
      process.env.GOOGLE_OAUTH_CLIENT_ID,
      process.env.GOOGLE_OAUTH_CLIENT_SECRET,
      process.env.GOOGLE_OAUTH_REDIRECT_URI
    );
    oAuth2Client.setCredentials({ refresh_token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN });
    return google.drive({ version: "v3", auth: oAuth2Client });
  }

  if (process.env.GOOGLE_SERVICE_ACCOUNT_KEY_JSON) {
    const credenciais = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_KEY_JSON);
    const auth = new google.auth.GoogleAuth({
      credentials: credenciais,
      scopes: ["https://www.googleapis.com/auth/drive.file"],
    });
    return google.drive({ version: "v3", auth });
  }

  throw new Error(
    "Credenciais do Google não configuradas (defina GOOGLE_OAUTH_REFRESH_TOKEN, ou GOOGLE_SERVICE_ACCOUNT_KEY_JSON)"
  );
}

async function uploadParaDrive(caminhoLocal, nomeArquivo) {
  const folderId = process.env.GOOGLE_DRIVE_BACKUP_FOLDER_ID;
  if (!folderId) {
    throw new Error("GOOGLE_DRIVE_BACKUP_FOLDER_ID não configurado");
  }

  const drive = obterClienteDrive();
  const resposta = await drive.files.create({
    requestBody: {
      name: nomeArquivo,
      parents: [folderId],
    },
    media: {
      mimeType: "application/octet-stream",
      body: fs.createReadStream(caminhoLocal),
    },
    fields: "id, name, size",
  });

  return resposta.data;
}

/**
 * Remove do Drive backups mais antigos que BACKUP_RETENTION_DIAS (padrão: 30).
 */
async function aplicarRetencao() {
  const folderId = process.env.GOOGLE_DRIVE_BACKUP_FOLDER_ID;
  const diasRetencao = parseInt(process.env.BACKUP_RETENTION_DIAS || "30", 10);
  if (!folderId) return { removidos: 0 };

  const drive = obterClienteDrive();
  const limite = new Date(Date.now() - diasRetencao * 24 * 60 * 60 * 1000).toISOString();

  const listagem = await drive.files.list({
    q: `'${folderId}' in parents and name contains 'canario_backup_' and createdTime < '${limite}' and trashed = false`,
    fields: "files(id, name, createdTime)",
    pageSize: 1000,
  });

  const antigos = listagem.data.files || [];
  for (const arquivo of antigos) {
    await drive.files.delete({ fileId: arquivo.id });
    console.log(`🗑️ Backup antigo removido do Drive: ${arquivo.name}`);
  }

  return { removidos: antigos.length };
}

/**
 * Executa o backup completo: dump → upload → limpeza local → retenção →
 * contagem de linhas por tabela → comparação com o backup anterior → log.
 * @returns {Promise<object>}
 */
async function executarBackupCompleto() {
  const iniciadoEm = new Date();
  const nomeArquivo = montarNomeArquivo();
  const caminhoTemp = path.join(os.tmpdir(), nomeArquivo);

  try {
    console.log(`🗄️ Gerando dump do banco em ${caminhoTemp}...`);
    await executarPgDump(caminhoTemp);

    const tamanhoBytes = fs.statSync(caminhoTemp).size;
    console.log(`📦 Dump gerado (${(tamanhoBytes / 1024 / 1024).toFixed(2)} MB). Enviando para o Google Drive...`);

    let arquivoDrive;
    try {
      arquivoDrive = await uploadParaDrive(caminhoTemp, nomeArquivo);
    } catch (err) {
      console.error(`❌ Upload falhou, dump local mantido em ${caminhoTemp} para retry manual`);
      throw err;
    }

    fs.unlinkSync(caminhoTemp);
    console.log(`✅ Backup enviado ao Drive: ${arquivoDrive.name} (id: ${arquivoDrive.id})`);

    const { removidos } = await aplicarRetencao().catch((err) => {
      console.warn("⚠️ Falha ao aplicar retenção de backups antigos no Drive:", err.message);
      return { removidos: 0 };
    });
    if (removidos > 0) {
      console.log(`🧹 ${removidos} backup(s) antigo(s) removido(s) pela política de retenção`);
    }

    console.log("🔢 Contando registros de todas as tabelas...");
    const { contagens, total } = await contarRegistrosPorTabela();

    const contagemAnterior = await buscarContagemUltimoBackupSucesso();
    const tabelasDivergentes = compararComAnterior(contagens, contagemAnterior);
    if (tabelasDivergentes.length > 0) {
      console.warn("⚠️ Tabelas com queda relevante de registros vs. o backup anterior:", tabelasDivergentes);
    }

    const finalizadoEm = new Date();
    const duracaoSegundos = (finalizadoEm - iniciadoEm) / 1000;

    await registrarBackup({
      iniciadoEm,
      finalizadoEm,
      duracaoSegundos,
      status: "sucesso",
      arquivo: nomeArquivo,
      driveFileId: arquivoDrive.id,
      tamanhoBytes,
      contagemTabelas: contagens,
      totalRegistros: total,
      tabelasDivergentes,
    });

    return {
      arquivo: nomeArquivo,
      driveFileId: arquivoDrive.id,
      tamanhoBytes,
      duracaoSegundos,
      totalRegistros: total,
      tabelasDivergentes,
    };
  } catch (err) {
    const finalizadoEm = new Date();
    const duracaoSegundos = (finalizadoEm - iniciadoEm) / 1000;

    await registrarBackup({
      iniciadoEm,
      finalizadoEm,
      duracaoSegundos,
      status: "falha",
      mensagemErro: err.message || String(err),
    }).catch((logErr) => console.error("❌ Falha ao registrar log de backup:", logErr.message));

    throw err;
  }
}

module.exports = {
  executarBackupCompleto,
};
