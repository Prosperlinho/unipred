import http from "node:http";
let latestQr = null;
// UniPred WhatsApp group bot — run: npm i @whiskeysockets/baileys qrcode-terminal && node bot.mjs
// Env: BOT_SECRET (same as WHATSAPP_BOT_SECRET in Vercel), API_URL=https://unipred.site/api/whatsapp
import makeWASocket, { useMultiFileAuthState, DisconnectReason } from "@whiskeysockets/baileys";
import QRCode from "qrcode";

const API = process.env.API_URL || "https://unipred.site/api/whatsapp";
const SECRET = process.env.BOT_SECRET || process.env.WHATSAPP_BOT_SECRET;
if (!SECRET) { console.error("Set BOT_SECRET first"); process.exit(1); }

const { state, saveCreds } = await useMultiFileAuthState("auth");
import { HttpsProxyAgent } from "https-proxy-agent";
const agent = process.env.https_proxy ? new HttpsProxyAgent(process.env.https_proxy) : undefined;
const sock = makeWASocket({ auth: state, agent, fetchAgent: agent });
sock.ev.on("creds.update", saveCreds);
sock.ev.on("connection.update", ({ connection, qr, lastDisconnect }) => {
  if (qr) { latestQr = qr; QRCode.toFile("qr.png", qr, { width: 640 }); console.log("QR_READY - open the service URL to scan"); }
  if (connection === "open") console.log("Bot connected. Add this number to your group.");
  if (connection === "close" && lastDisconnect?.error?.output?.statusCode !== DisconnectReason.loggedOut)
    console.log("Disconnected — restart bot.mjs to reconnect.");
});

sock.ev.on("messages.upsert", async ({ messages }) => {
  for (const m of messages) {
    if (m.key.fromMe) continue;
    const text = m.message?.conversation || m.message?.extendedTextMessage?.text || "";
    const isGroup = m.key.remoteJid?.endsWith("@g.us");
    const trigger = text.match(/^\s*(?:@unipred|\/trade|unipred)\b[:\s]*(.*)$/i);
    if (isGroup && !trigger) continue;
    const command = isGroup ? trigger[1].trim() : text.trim();
    if (!command) continue;
    const phone = (m.key.participant || m.key.remoteJid || "").split("@")[0];
    try {
      const res = await fetch(API, { method: "POST", headers: { "content-type": "application/json", "x-bot-secret": SECRET }, body: JSON.stringify({ phone, text: command }) });
      const { reply } = await res.json();
      if (reply) await sock.sendMessage(m.key.remoteJid, { text: reply }, { quoted: m });
    } catch (e) { console.error(e); }
  }
});

// Tiny web page so Render free tier stays awake + QR is scannable from phone.
http.createServer(async (req, res) => {
  if (latestQr) {
    const png = await QRCode.toBuffer(latestQr, { width: 640 });
    res.writeHead(200, { "content-type": "image/png" }); return res.end(png);
  }
  res.writeHead(200, { "content-type": "text/plain" }); res.end("UniPred bot running. QR appears here when pairing is needed.");
}).listen(process.env.PORT || 3000);
