require("dotenv").config();
const fastify = require("fastify")({ logger: true });
const { executarBackupCompleto } = require("./backupService");

const PORT = parseInt(process.env.PORT || "3100", 10);
const TOKEN = process.env.BACKUP_SERVICE_TOKEN;

let executando = false;

fastify.get("/health", async () => ({ status: "ok" }));

fastify.post("/backup-canario", async (request, reply) => {
  if (!TOKEN) {
    return reply.code(500).send({ error: "BACKUP_SERVICE_TOKEN não configurado no serviço" });
  }

  const auth = request.headers.authorization || "";
  if (auth !== `Bearer ${TOKEN}`) {
    return reply.code(401).send({ error: "Não autorizado" });
  }

  if (executando) {
    return reply.code(409).send({ error: "Backup já está em execução" });
  }

  executando = true;
  try {
    const resultado = await executarBackupCompleto();
    return reply.code(200).send({ status: "ok", ...resultado });
  } catch (err) {
    request.log.error(err);
    return reply.code(500).send({ status: "erro", error: err.message });
  } finally {
    executando = false;
  }
});

fastify.listen({ port: PORT, host: "0.0.0.0" }, (err, address) => {
  if (err) {
    fastify.log.error(err);
    process.exit(1);
  }
  console.log(`🚀 canario-backup-service rodando em ${address}`);
});
