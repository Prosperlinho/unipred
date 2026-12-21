// UniPred WhatsApp group bot — Render edition.
// Same runner as the laptop package (reconnect, LID-safe phone lookup,
// message-id idempotency, tag detection), plus a tiny web page on
// process.env.PORT so Render's free tier can serve the pairing QR.
// Env: WHATSAPP_BOT_SECRET (same value as in Vercel). Never commit secrets.
import http from "node:http";
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
} from "@whiskeysockets/baileys";
import pino from "pino";
import QRCode from "qrcode";

const API = process.env.UNIPRED_API_URL || "https://unipred.site/api/whatsapp";
const SECRET = process.env.WHATSAPP_BOT_SECRET || process.env.BOT_SECRET;
if (!SECRET) {
  console.error("WHATSAPP_BOT_SECRET missing — set it in Render env vars.");
  process.exit(1);
}

let latestQr = null;
let connected = false;
const lastReplyAt = new Map();

function textOf(msg) {
  const m = msg.message;
  return (m?.conversation || m?.extendedTextMessage?.text || "").trim();
}

function phoneOf(jid) {
  if (!jid || !jid.endsWith("@s.whatsapp.net")) return null;
  return jid.split("@")[0].split(":")[0].replace(/\D/g, "") || null;
}

async function askApi(phone, text, messageId) {
  const res = await fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json", "x-bot-secret": SECRET },
    body: JSON.stringify({ phone, text, message_id: messageId }),
  });
  if (!res.ok) throw new Error(`API ${res.status}`);
  const data = await res.json();
  return data.reply ?? null;
}

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState("auth");
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({ version, auth: state, logger: pino({ level: "silent" }) });
  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      latestQr = qr;
      console.log("QR ready — open the service URL to scan.");
    }
    if (connection === "open") {
      connected = true;
      latestQr = null;
      console.log("Bot connected:", sock.user?.id);
    }
    if (connection === "close") {
      connected = false;
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        latestQr = null;
        console.error("Logged out. Restart the service and scan a fresh QR.");
        return;
      }
      // 515 restartRequired right after a QR scan is normal — reconnect
      // with the saved credentials instead of dying.
      console.log(`Connection closed (${code ?? "?"}), reconnecting…`);
      setTimeout(() => start().catch((e) => console.error(e)), code === 515 ? 0 : 3000);
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      try {
        if (!msg.message || msg.key.fromMe) continue;
        const remoteJid = msg.key.remoteJid || "";
        if (remoteJid === "status@broadcast" || remoteJid.endsWith("@newsletter")) continue;
        const isGroup = remoteJid.endsWith("@g.us");
        let text = textOf(msg);
        if (!text) continue;

        if (isGroup) {
          const mentioned = msg.message.extendedTextMessage?.contextInfo?.mentionedJid || [];
          const botIds = [sock.user?.id, sock.user?.lid]
            .filter(Boolean)
            .map((j) => j.split(":")[0] + "@" + j.split("@")[1]);
          const tagged =
            mentioned.some((j) => botIds.includes(j)) ||
            /@unipred\b/i.test(text) ||
            /^\/trade\b/i.test(text);
          if (!tagged) continue;
          text = text
            .replace(/@unipred\b/gi, "")
            .replace(/^\/trade\b/i, "")
            .replace(/@\d{7,}/g, "")
            .trim();
          if (!text) text = "help";
        }

        const senderJid = isGroup
          ? msg.key.participantAlt || msg.key.participant
          : msg.key.remoteJidAlt || remoteJid;
        const phone = phoneOf(senderJid);
        if (!phone) {
          await sock.sendMessage(
            remoteJid,
            { text: "I couldn't read your number from the group. DM me directly to link and trade." },
            { quoted: msg },
          );
          continue;
        }

        const now = Date.now();
        if (now - (lastReplyAt.get(phone) || 0) < 2000) continue;
        lastReplyAt.set(phone, now);

        const reply = await askApi(phone, text, msg.key.id);
        if (reply) await sock.sendMessage(remoteJid, { text: reply }, { quoted: msg });
      } catch (e) {
        console.error("message error:", e.message);
      }
    }
  });
}

// Tiny web page: QR while pairing, plain status once connected.
http
  .createServer(async (req, res) => {
    if (latestQr && !connected) {
      const png = await QRCode.toBuffer(latestQr, { width: 640 });
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
      return res.end(png);
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(
      connected
        ? "UniPred bot connected. Add this number to your group and tag @unipred markets."
        : "UniPred bot starting. Refresh in a few seconds for the QR.",
    );
  })
  .listen(process.env.PORT || 3000);

start().catch((e) => {
  console.error(e);
  process.exit(1);
});
