const { pool } = require("./db");

const LIMITE_QUEDA_PERCENTUAL = 20; // alerta se uma tabela perder 20%+ das linhas vs. o último backup

/**
 * Conta as linhas de todas as tabelas do schema public (exceto backup_logs)
 * usando COUNT(*) exato. Rodado logo após o pg_dump, como snapshot próximo
 * do momento em que o dump foi gerado.
 */
async function contarRegistrosPorTabela() {
  const { rows: tabelas } = await pool.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename != 'backup_logs' ORDER BY tablename`
  );

  const contagens = {};
  let total = 0;

  for (const { tablename } of tabelas) {
    const { rows } = await pool.query(`SELECT COUNT(*)::bigint AS total FROM "${tablename}"`);
    const count = Number(rows[0].total);
    contagens[tablename] = count;
    total += count;
  }

  return { contagens, total };
}

async function buscarContagemUltimoBackupSucesso() {
  const { rows } = await pool.query(
    `SELECT contagem_tabelas FROM backup_logs WHERE status = 'sucesso' ORDER BY id DESC LIMIT 1`
  );
  return rows[0]?.contagem_tabelas || null;
}

/**
 * Compara a contagem atual com a do último backup bem-sucedido e sinaliza
 * tabelas que perderam uma fração grande de linhas (possível problema no
 * dump, ou dado apagado inesperadamente).
 */
function compararComAnterior(contagemAtual, contagemAnterior) {
  if (!contagemAnterior) return [];

  const alertas = [];
  for (const [tabela, contagemAnteriorTabela] of Object.entries(contagemAnterior)) {
    if (!contagemAnteriorTabela) continue;

    const contagemAtualTabela = contagemAtual[tabela] ?? 0;
    const quedaPercentual = ((contagemAnteriorTabela - contagemAtualTabela) / contagemAnteriorTabela) * 100;

    if (quedaPercentual >= LIMITE_QUEDA_PERCENTUAL) {
      alertas.push({
        tabela,
        anterior: contagemAnteriorTabela,
        atual: contagemAtualTabela,
        quedaPercentual: Number(quedaPercentual.toFixed(1)),
      });
    }
  }

  return alertas;
}

async function registrarBackup(log) {
  await pool.query(
    `INSERT INTO backup_logs
      (iniciado_em, finalizado_em, duracao_segundos, status, arquivo, drive_file_id,
       tamanho_bytes, contagem_tabelas, total_registros, tabelas_divergentes, mensagem_erro)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [
      log.iniciadoEm,
      log.finalizadoEm,
      log.duracaoSegundos,
      log.status,
      log.arquivo || null,
      log.driveFileId || null,
      log.tamanhoBytes || null,
      log.contagemTabelas ? JSON.stringify(log.contagemTabelas) : null,
      log.totalRegistros ?? null,
      log.tabelasDivergentes && log.tabelasDivergentes.length > 0 ? JSON.stringify(log.tabelasDivergentes) : null,
      log.mensagemErro || null,
    ]
  );
}

module.exports = {
  contarRegistrosPorTabela,
  buscarContagemUltimoBackupSucesso,
  compararComAnterior,
  registrarBackup,
};
