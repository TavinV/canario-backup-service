require("dotenv").config();
const http = require("http");
const { URL } = require("url");
const { google } = require("googleapis");

const PORT = 8085;
const REDIRECT_URI = process.env.GOOGLE_OAUTH_REDIRECT_URI || `http://localhost:${PORT}/oauth2callback`;

const oAuth2Client = new google.auth.OAuth2(
  process.env.GOOGLE_OAUTH_CLIENT_ID,
  process.env.GOOGLE_OAUTH_CLIENT_SECRET,
  REDIRECT_URI
);

const authUrl = oAuth2Client.generateAuthUrl({
  access_type: "offline",
  prompt: "consent", // força retorno de refresh_token mesmo se já autorizado antes
  scope: ["https://www.googleapis.com/auth/drive.file"],
});

console.log("\n Abra esta URL no SEU navegador (logado na conta dona da pasta do Drive):\n");
console.log(authUrl);
console.log("\nAguardando autorização...\n");

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);
    if (url.pathname !== "/oauth2callback") {
      res.writeHead(404);
      res.end();
      return;
    }

    const code = url.searchParams.get("code");
    if (!code) {
      res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
      res.end("<h1>Erro: código de autorização não recebido.</h1>");
      return;
    }

    const { tokens } = await oAuth2Client.getToken(code);

    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<h1>Autorizado com sucesso! Pode fechar esta aba.</h1>");

    console.log("\n✅ REFRESH_TOKEN obtido:\n");
    console.log(tokens.refresh_token || "(nenhum refresh_token retornado — revogue o acesso do app na sua conta Google e rode de novo com prompt=consent)");
    console.log("\nAdicione essa linha no .env:\n");
    console.log(`GOOGLE_OAUTH_REFRESH_TOKEN=${tokens.refresh_token}\n`);

    server.close(() => process.exit(0));
  } catch (err) {
    console.error("❌ Erro ao trocar código por token:", err.message);
    res.writeHead(500);
    res.end("Erro. Veja o terminal.");
    server.close(() => process.exit(1));
  }
});

server.listen(PORT, () => {
  console.log(`Servidor local aguardando callback em http://localhost:${PORT}/oauth2callback`);
});
