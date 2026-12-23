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
import { useRemoteAuthState } from "./auth.mjs";

const API = process.env.UNIPRED_API_URL || "https://unipred.site/api/whatsapp";
const SECRET = process.env.WHATSAPP_BOT_SECRET || process.env.BOT_SECRET;
if (!SECRET) {
  // Don't crash-loop: Render would just show a failed deploy. Serve a plain
  // status page naming the missing variable instead (see server below),
  // and don't start WhatsApp until it's set.
  console.error("WHATSAPP_BOT_SECRET missing — set it in Render env vars, then redeploy.");
}

let latestQr = null;
let connected = false;
let activeSock = null;
let restartTimer = null;
let lastCloseCode = null;
let authStore = "unknown";
let lastMessageAt = null;
let lastReplyAtMs = null;
let lastError = null;
let lastApiMs = null;
let lastApiStatus = null;
let lastSendMs = null;
let authStats = null;
const startedAt = Date.now();
const lastReplyAt = new Map();
const chatQueues = new Map();
const seenIds = new Set();

function textOf(msg) {
  const m = msg.message;
  return (m?.conversation || m?.extendedTextMessage?.text || "").trim();
}

function phoneOf(jid) {
  if (!jid || !jid.endsWith("@s.whatsapp.net")) return null;
  return jid.split("@")[0].split(":")[0].replace(/\D/g, "") || null;
}

async function askApi(phone, text, messageId, isGroup, quotedText, chatId) {
  const t0 = Date.now();
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bot-secret": SECRET },
      body: JSON.stringify({ phone, text, message_id: messageId, is_group: !!isGroup, quoted_text: quotedText || "", chat_id: chatId || "" }),
      // 15s hard cap. No cap here plus a slow route once held the
      // per-member queue until the watchdog on every message.
      signal: AbortSignal.timeout(15_000),
    });
    lastApiStatus = res.status;
    if (!res.ok) throw new Error(`API ${res.status}`);
    const data = await res.json();
    return data.reply ?? null;
  } finally {
    lastApiMs = Date.now() - t0;
    console.log(`api status=${lastApiStatus ?? "timeout"} ms=${lastApiMs}`);
  }
}

async function start() {
  // Pairing lives in UniPred's database (encrypted, see auth.mjs) so a
  // Render redeploy or spin-down no longer wipes it and forces a fresh
  // QR scan. If migration 0040 has not been run yet the endpoint says
  // 503 and we fall back to local files — no worse than before.
  let auth;
  try {
    auth = await useRemoteAuthState({ apiUrl: API, secret: SECRET });
    authStore = "database";
    console.log("Pairing store: database (survives redeploys).");
  } catch (e) {
    console.error(`Pairing store unavailable (${e.message}) — using local files; QR re-scan will be needed after redeploys until migration 0040 is run.`);
    authStore = "local-files";
    auth = await useMultiFileAuthState("auth");
  }
  const { state, saveCreds } = auth;
  authStats = auth.stats || null;
  // This fetches from GitHub raw on every start. If it failed, start()
  // threw and nothing retried: status page said starting forever and
  // keep-alive kept the dead process awake so Render never restarted
  // it. Fall back to the bundled version instead.
  let version;
  try {
    version = (await Promise.race([
      fetchLatestBaileysVersion(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("version fetch timeout")), 5_000)),
    ])).version;
  } catch (e) {
    console.error(`Baileys version fetch failed (${e.message}), using bundled version.`);
  }
  // One socket at a time: a leftover socket from before a reconnect
  // fights the new one (440 connectionReplaced) and both go silent.
  try { activeSock?.end(undefined); } catch {}
  const sock = makeWASocket({ ...(version ? { version } : {}), auth: state, logger: pino({ level: "silent" }) });
  activeSock = sock;
  sock.ev.on("creds.update", () => { saveCreds().catch((e) => console.error("saveCreds failed:", e.message)); });

  const scheduleRestart = (delay) => {
    if (restartTimer) return;
    restartTimer = setTimeout(async () => {
      restartTimer = null;
      // Wait for queued pairing writes to land before re-reading them —
      // restarting on stale unpaired creds after a QR scan loops forever.
      try { await auth.flush?.(); } catch {}
      startWithRetry();
    }, delay);
  };

  sock.ev.on("connection.update", ({ connection, lastDisconnect, qr }) => {
    if (qr) {
      latestQr = qr;
      console.log("QR ready — open the service URL to scan.");
    }
    if (connection === "open") {
      connected = true;
      latestQr = null;
      lastError = null;
      console.log("Bot connected:", sock.user?.id, "authStore:", authStore);
    }
    if (connection === "close") {
      connected = false;
      if (sock !== activeSock) return; // stale socket, already replaced
      const code = lastDisconnect?.error?.output?.statusCode;
      lastCloseCode = code ?? null;
      lastError = `connection closed ${code ?? "?"}`;
      if (code === DisconnectReason.loggedOut) {
        latestQr = null;
        console.error("Logged out. Clearing stored pairing and showing a fresh QR.");
        // With a persistent store, dead credentials would otherwise be
        // retried forever. Clear them and restart into pairing mode.
        (async () => {
          try { await auth.clearAll?.(); } catch (e) { console.error("clear pairing failed:", e.message); }
          scheduleRestart(1000);
        })();
        return;
      }
      // 515 restartRequired right after a QR scan is normal — reconnect
      // with the saved credentials instead of dying.
      console.log(`Connection closed (${code ?? "?"}), reconnecting…`);
      scheduleRestart(code === 515 ? 500 : 3000);
    }
  });

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      // Redelivery dedupe here, so the API can skip its dedupe write
      // for chat and view messages.
      const id = msg.key.id || "";
      if (id) {
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        if (seenIds.size > 2000) seenIds.delete(seenIds.values().next().value);
      }
      const jid = msg.key.remoteJid || "";
      // Queue per member, not per group. One slow model reply used to
      // block every other member in Kingsmen behind it. Order still
      // holds for each member, which is what pending trades need.
      // Untagged casual group chat never enters a queue. It used to
      // queue behind hung sends from the same member, then each one
      // tripped the watchdog log and looked like a total deadlock.
      const rawText = textOf(msg);
      if (jid.endsWith("@g.us") && rawText && !/^!/.test(rawText.trim())) {
        const ctx0 = msg.message?.extendedTextMessage?.contextInfo || {};
        const userPart0 = (j) => String(j || "").split("@")[0].split(":")[0];
        const botUsers0 = new Set([activeSock?.user?.id, activeSock?.user?.lid].filter(Boolean).map(userPart0));
        const forBot = !!ctx0.quotedMessage && [ctx0.participant, ctx0.participantAlt].some((j) => j && botUsers0.has(userPart0(j)))
          || (ctx0.mentionedJid || []).some((j) => botUsers0.has(userPart0(j)))
          || /@unipred\b/i.test(rawText) || /^unipred\b/i.test(rawText) || /^\/trade\b/i.test(rawText)
          || [...botUsers0].some((u) => u && rawText.includes("@" + u));
        if (!forBot) continue;
      }
      const sender = msg.key.participantAlt || msg.key.participant || jid;
      const queueKey = `${jid}|${sender}`;
      // Watchdog: one stuck message must never block this member forever.
      // Baileys sendMessage on a half-open socket can hang with no error,
      // which deadlocked the per-member queue: typing, then silence on
      // every later message from that member. 25s cap, then move on.
      const run = () => Promise.race([
        handleMessage(msg),
        new Promise((resolve) => setTimeout(() => {
          console.error(`queue watchdog: message ${id} exceeded 45s, releasing queue`);
          resolve();
        }, 45_000)),
      ]);
      const queued = (chatQueues.get(queueKey) || Promise.resolve()).then(run, run);
      chatQueues.set(queueKey, queued);
      queued.finally(() => { if (chatQueues.get(queueKey) === queued) chatQueues.delete(queueKey); });
    }
  });

  async function handleMessage(msg) {
      let remoteJid = msg.key.remoteJid || "";
      try {
        if (!msg.message || msg.key.fromMe) return;
        if (remoteJid === "status@broadcast" || remoteJid.endsWith("@newsletter")) return;
        const isGroup = remoteJid.endsWith("@g.us");
        let quotedText = "";
        let text = textOf(msg);
        if (!text) return;

        if (isGroup) {
          // A real WhatsApp mention arrives as "@<number-or-lid>", not the
          // saved name "@Unipred", and the mentioned JID may use the bot's
          // LID while sock.user.id is its phone JID (or vice versa). Compare
          // only the user part of every ID we have, and also accept the
          // "@<digits>" form in the text itself, so a tag can't slip past
          // on an ID-format mismatch and fail silently.
          const ctx = msg.message.extendedTextMessage?.contextInfo || {};
          const mentioned = ctx.mentionedJid || [];
          // Reply-to-bot: quoted message authored by the bot (participant
          // may be phone JID or LID — compare user parts like mentions).
          const quotedMsg = ctx.quotedMessage;
          quotedText = (quotedMsg?.conversation || quotedMsg?.extendedTextMessage?.text || "").slice(0, 1000);
          const userPart = (j) => String(j || "").split("@")[0].split(":")[0];
          const botUsers = new Set([sock.user?.id, sock.user?.lid].filter(Boolean).map(userPart));
          const repliedToBot = !!quotedMsg && [ctx.participant, ctx.participantAlt].some((j) => j && botUsers.has(userPart(j)));
          const tagged = repliedToBot ||
            mentioned.some((j) => botUsers.has(userPart(j))) ||
            [...botUsers].some((u) => u && text.includes("@" + u)) ||
            /@unipred\b/i.test(text) ||
            /^unipred\b/i.test(text) ||
            /^\/trade\b/i.test(text) ||
            // Mention ID we don't recognise (LID not exposed yet) but a
            // bot command straight after it — that is unmistakably for us.
            /^@\d{7,}\s+(!|\/?(markets|list|help|rooms|balance|create room|create market|join room|yes|no)\b)/i.test(text);
          // One line per group message so Render Logs show whether the bot
          // heard it and why it did or didn't answer — no more guessing.
          console.log(
            `group msg tagged=${tagged} replied=${repliedToBot} mentioned=${mentioned.join(",") || "-"} bot=${[...botUsers].join(",") || "-"}`,
          );
          if (!tagged && !/^!/.test(text.trim())) return;
          // Instant feedback while the API and model work.
          sock.sendPresenceUpdate("composing", remoteJid).catch(() => {});
          text = text
            .replace(/@unipred\b/gi, "")
            .replace(/^unipred\b/i, "")
            .replace(/^\/trade\b/i, "")
            .replace(/@\d{7,}/g, "")
            .trim()
            .replace(/^\//, "")
            .trim();
          if (!text) text = "help";
        }

        const senderJid = isGroup
          ? msg.key.participantAlt || msg.key.participant
          : msg.key.remoteJidAlt || remoteJid;
        let phone = phoneOf(senderJid);
        if (!phone && senderJid?.endsWith("@lid")) {
          // LID addressing with no participantAlt: resolve via the
          // signal store instead of silently dropping the member.
          try {
            const pn = await Promise.race([
              sock.signalRepository?.lidMapping?.getPNForLID(senderJid),
              new Promise((resolve) => setTimeout(() => resolve(null), 2_000)),
            ]);
            phone = phoneOf(pn);
          } catch {}
          console.log(`lid sender resolved=${!!phone}`);
        }
        lastMessageAt = Date.now();
        if (!phone) {
          // Group + unreadable number = silence (unlinked rule, no spam).
          if (!isGroup) await sock.sendMessage(remoteJid, { text: "I couldn't read your number. Try again." }, { quoted: msg });
          return;
        }

        // 5s cooldown is ONLY for !markets spam — other commands must not
        // start the clock, or !trade then !markets gets silently dropped.
        const now = Date.now();
        if (/^!markets\b/i.test(text) || /^(show|list|see)?\s*(me\s+)?(the\s+)?markets\b/i.test(text)) {
          if (now - (lastReplyAt.get(phone) || 0) < 5000) return;
          lastReplyAt.set(phone, now);
        }

        if (!isGroup) sock.sendPresenceUpdate("composing", remoteJid).catch(() => {});
        // Blue ticks at once, then keep typing alive. WhatsApp typing
        // expires in seconds, so a slow model reply looked like silence.
        sock.readMessages([msg.key]).catch(() => {});
        const typing = setInterval(() => {
          sock.sendPresenceUpdate("composing", remoteJid).catch(() => {});
        }, 4000);
        let reply;
        try {
          reply = await askApi(phone, text, msg.key.id, isGroup, quotedText, remoteJid);
        } finally {
          clearInterval(typing);
          sock.sendPresenceUpdate("paused", remoteJid).catch(() => {});
        }
        // Tagged/replied messages must never end in silence. A null reply
        // here means the API chose silence (duplicate or cooldown); the
        // runner already dedupes, so answer plainly instead of typing
        // and vanishing.
        if (!reply && isGroup) reply = "I heard you. Say that again, or reply \"show markets\".";
        if (reply) {
          // One send attempt, 20s cap, no retry. Retrying a timed-out
          // group send re-encrypts for every participant and doubles
          // the hang; the message may also still land, so a retry can
          // duplicate. Send timing is logged so logs separate API time
          // from WhatsApp send time.
          const sendT0 = Date.now();
          try {
            await Promise.race([
              sock.sendMessage(remoteJid, { text: reply }, { quoted: msg }),
              new Promise((_, reject) => setTimeout(() => reject(new Error("send timeout")), 20_000)),
            ]);
            lastReplyAtMs = Date.now();
          } finally {
            lastSendMs = Date.now() - sendT0;
            console.log(`send ms=${lastSendMs} group=${isGroup}`);
          }
        }
      } catch (e) {
        lastError = e.message;
        console.error("message error:", e.message);
        // Never fail silently: a 401 means the Render and Vercel secrets
        // don't match, anything else means the site/API is unreachable.
        // Naming it in the reply saves a round of guessing.
        if (!/send timeout/.test(e.message)) {
          try {
            const hint = /API 401/.test(e.message)
              ? "the bot secret in Render doesn't match the one in Vercel"
              : "UniPred didn't answer";
            await Promise.race([
              sock.sendMessage(
                remoteJid,
                { text: `I heard you, but ${hint}. Tell the admin. Your trade was not placed.` },
                { quoted: msg },
              ),
              new Promise((resolve) => setTimeout(resolve, 5_000)),
            ]);
          } catch {}
        }
      }
  }
}

// Tiny web page: QR while pairing, plain status once connected.
http
  .createServer(async (req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify({
        connected, authStore, lastCloseCode, lastError,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        lastMessageAt: lastMessageAt ? new Date(lastMessageAt).toISOString() : null,
        lastReplyAt: lastReplyAtMs ? new Date(lastReplyAtMs).toISOString() : null,
        queues: chatQueues.size,
        lastApiMs, lastApiStatus, lastSendMs,
        auth: authStats ? authStats() : null,
        qrPending: !!latestQr && !connected,
      }));
    }
    if (latestQr && !connected) {
      const png = await QRCode.toBuffer(latestQr, { width: 640 });
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
      return res.end(png);
    }
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(
      !SECRET
        ? "UniPred bot is missing WHATSAPP_BOT_SECRET. In Render: Environment → add WHATSAPP_BOT_SECRET (same value as in Vercel) → save and redeploy. Then refresh this page for the QR."
        : connected
          ? `UniPred bot connected. Pairing store: ${authStore}. Last message: ${lastMessageAt ? new Date(lastMessageAt).toISOString() : "none yet"}. Last reply: ${lastReplyAtMs ? new Date(lastReplyAtMs).toISOString() : "none yet"}.`
          : `UniPred bot starting/reconnecting${lastCloseCode ? ` (last close code ${lastCloseCode})` : ""}. Pairing store: ${authStore}. Refresh in a few seconds for the QR. If this stays for minutes, screenshot Render Logs.`,
    );
  })
  .listen(process.env.PORT || 3000);

// Start with retry, forever. Any transient failure (auth API, version
// fetch, network) used to kill or strand the bot until a redeploy,
// while keep-alive kept the dead process awake. Backoff 3s to 30s.
async function startWithRetry() {
  let delay = 3_000;
  for (;;) {
    try {
      await start();
      return;
    } catch (e) {
      lastError = `start failed: ${e.message}`;
      console.error(`start failed (${e.message}), retrying in ${Math.round(delay / 1000)}s`);
      await new Promise((r) => setTimeout(r, delay));
      delay = Math.min(30_000, delay * 2);
    }
  }
}
if (SECRET) startWithRetry();

// Render's free tier spins down after 15 minutes without inbound HTTP
// traffic — and WhatsApp group messages are NOT inbound HTTP, so nothing
// would wake the bot. The pairing itself now lives in the database
// (auth.mjs), so a nap no longer forces a QR re-scan, but a sleeping bot
// still answers nothing. Pinging our own public URL every 5 minutes
// counts as inbound traffic and keeps it awake. One free service kept
// awake uses ~730 of the 750 free instance hours/month.
const SELF_URL = process.env.RENDER_EXTERNAL_URL;
const keepAlive = () => {
  if (SELF_URL) fetch(SELF_URL).catch((e) => console.error("keep-alive ping failed:", e.message));
  // Keep the Vercel function warm too. A cold route import was adding
  // seconds to the first reply after a quiet spell.
  if (SECRET) fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json", "x-bot-secret": SECRET },
    body: JSON.stringify({ warm: true }),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => {});
};
keepAlive();
setInterval(keepAlive, 4 * 60 * 1000);
