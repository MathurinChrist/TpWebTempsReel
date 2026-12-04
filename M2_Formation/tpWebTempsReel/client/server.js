import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? "3000");
const socketPort = String(process.env.SOCKET_PORT ?? "3001");

const app = express();

app.get("/config.js", (_req, res) => {
  res.type("application/javascript; charset=utf-8");
  res.set("Cache-Control", "no-store");
  res.send(`window.SALON_CONFIG = ${JSON.stringify({ socketPort })};\n`);
});

app.get("/animateur", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "animateur.html"));
});

app.use((req, res, next) => {
  if (req.path.endsWith(".js") || req.path.endsWith(".css") || req.path.endsWith(".html")) {
    res.set("Cache-Control", "no-store");
  }
  next();
});

app.use("/vendor", express.static(path.join(__dirname, "node_modules", "socket.io-client", "dist")));
app.use(express.static(path.join(__dirname, "public")));

app.listen(port, "0.0.0.0", () => {
  console.log(`client prêt sur http://localhost:${port}`);
});
