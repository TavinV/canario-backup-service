// Lista os backups do Drive e baixa um deles, conferindo tamanho e MD5.
//
//   node scripts/baixarBackup.js --listar
//   node scripts/baixarBackup.js <pasta-destino>            (baixa o mais recente)
//   node scripts/baixarBackup.js <pasta-destino> <arquivo>  (baixa um específico)
//
// Usa as mesmas variáveis GOOGLE_* do serviço (.env na raiz deste repositório).
require("dotenv").config({ path: require("path").join(__dirname, "..", ".env") });
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { pipeline } = require("stream/promises");
const { google } = require("googleapis");

// O nome vem do Drive e vira caminho no disco: só aceita o formato que o serviço gera.
const NOME_VALIDO = /^canario_backup_[\w-]+\.dump$/;

function clienteDrive() {
  const auth = new google.auth.OAuth2(
    process.env.GOOGLE_OAUTH_CLIENT_ID,
    process.env.GOOGLE_OAUTH_CLIENT_SECRET,
    process.env.GOOGLE_OAUTH_REDIRECT_URI
  );
  auth.setCredentials({ refresh_token: process.env.GOOGLE_OAUTH_REFRESH_TOKEN });
  return google.drive({ version: "v3", auth });
}

async function listar(drive) {
  const { data } = await drive.files.list({
    q: `'${process.env.GOOGLE_DRIVE_BACKUP_FOLDER_ID}' in parents and name contains 'canario_backup_' and trashed = false`,
    fields: "files(id, name, size, createdTime, md5Checksum)",
    orderBy: "createdTime desc",
    pageSize: 1000,
  });
  return (data.files || []).filter((a) => NOME_VALIDO.test(a.name));
}

async function main() {
  const [destino, nome] = process.argv.slice(2);
  if (!destino) {
    console.error("Uso: node scripts/baixarBackup.js --listar | <pasta-destino> [arquivo]");
    process.exit(1);
  }

  const drive = clienteDrive();
  const arquivos = await listar(drive);

  if (destino === "--listar") {
    for (const a of arquivos) console.log(`${a.createdTime}  ${a.name}  ${(a.size / 1048576).toFixed(1)} MB`);
    return;
  }

  const alvo = nome ? arquivos.find((a) => a.name === nome) : arquivos[0];
  if (!alvo) throw new Error(nome ? `Backup não encontrado: ${nome}` : "Nenhum backup na pasta");

  fs.mkdirSync(destino, { recursive: true });
  const caminho = path.join(destino, alvo.name);
  console.log(`Baixando ${alvo.name} (${(alvo.size / 1048576).toFixed(1)} MB)...`);

  // Só ganha o nome final depois do MD5. O provisório também termina em .dump
  // para continuar coberto pelo .gitignore.
  const parcial = caminho.replace(/\.dump$/, ".parcial.dump");
  const inicio = Date.now();
  let segundos;
  try {
    const resposta = await drive.files.get({ fileId: alvo.id, alt: "media" }, { responseType: "stream" });
    await pipeline(resposta.data, fs.createWriteStream(parcial));
    segundos = ((Date.now() - inicio) / 1000).toFixed(1);

    const hash = crypto.createHash("md5");
    await pipeline(fs.createReadStream(parcial), hash);
    if (hash.digest("hex") !== alvo.md5Checksum) {
      throw new Error("MD5 do arquivo baixado não confere com o do Drive");
    }
    fs.renameSync(parcial, caminho);
  } catch (err) {
    fs.rmSync(parcial, { force: true });
    throw err;
  }

  console.log(`OK em ${segundos}s: ${caminho} (MD5 confere)`);
}

main().catch((err) => {
  console.error("ERRO:", err.message);
  process.exit(1);
});
