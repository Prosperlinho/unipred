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
import { sendReply, withTimeout } from "./send.mjs";
import { createLease } from "./lease.mjs";
import { randomUUID } from "node:crypto";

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
let lastStage = null;
let lastSendError = null;
let sendAttempts = 0;
let sendFailures = 0;
const groupMetaCache = new Map(); // jid -> { meta, at }
const GROUP_META_TTL_MS = 10 * 60 * 1000;
const GROUP_META_MAX = 50;
function setGroupMeta(jid, meta) {
  if (groupMetaCache.has(jid)) groupMetaCache.delete(jid);
  groupMetaCache.set(jid, { meta, at: Date.now() });
  while (groupMetaCache.size > GROUP_META_MAX) {
    groupMetaCache.delete(groupMetaCache.keys().next().value);
  }
}
const startedAt = Date.now();
// One process = one instance id. Only the lease holder may connect;
// overlapping Render deploys used to fight over the same pairing
// (440 connectionReplaced loop, typing then ghost).
const instanceId = randomUUID();
const lease = SECRET ? createLease({ apiUrl: API, secret: SECRET, instanceId }) : null;
let leaseHeld = false;
let leaseTimer = null;
let reconnectBackoffMs = 3_000;
let droppedStale = 0;
let droppedQueue = 0;
const queueDepth = new Map();
const lastReplyAt = new Map();
const chatQueues = new Map();
const seenIds = new Set();
let totalQueued = 0;
const MAX_TOTAL_QUEUED = 60;

function textOf(msg) {
  const m = msg.message;
  // Cap incoming text: a huge paste must not sit in queues/API calls.
  return (m?.conversation || m?.extendedTextMessage?.text || "").trim().slice(0, 4000);
}

// Keep only fields handleMessage/sendReply need, so queued closures
// do not retain full Baileys messages (media metadata etc).
function slimMsg(msg) {
  const ctx = msg.message?.extendedTextMessage?.contextInfo || {};
  const q = ctx.quotedMessage || null;
  return {
    key: {
      id: msg.key.id, remoteJid: msg.key.remoteJid,
      participant: msg.key.participant, participantAlt: msg.key.participantAlt,
      remoteJidAlt: msg.key.remoteJidAlt, fromMe: msg.key.fromMe,
    },
    messageTimestamp: msg.messageTimestamp,
    message: {
      conversation: msg.message?.conversation?.slice(0, 4000),
      extendedTextMessage: msg.message?.extendedTextMessage ? {
        text: msg.message.extendedTextMessage.text?.slice(0, 4000),
        contextInfo: {
          mentionedJid: ctx.mentionedJid, participant: ctx.participant,
          participantAlt: ctx.participantAlt,
          quotedMessage: q ? {
            conversation: q.conversation?.slice(0, 1000),
            extendedTextMessage: q.extendedTextMessage
              ? { text: q.extendedTextMessage.text?.slice(0, 1000) } : undefined,
          } : undefined,
        },
      } : undefined,
    },
  };
}

function endSocket(sock) {
  if (!sock) return;
  try { sock.ev?.removeAllListeners?.(); } catch {}
  try { sock.end(undefined); } catch {}
}

// Prune small maps/caches so they cannot grow for process lifetime.
setInterval(() => {
  const now = Date.now();
  for (const [jid, hit] of groupMetaCache) {
    if (now - hit.at >= GROUP_META_TTL_MS) groupMetaCache.delete(jid);
  }
  for (const [phone, at] of lastReplyAt) {
    if (now - at > 60_000) lastReplyAt.delete(phone);
  }
  for (const [k, depth] of queueDepth) if (!depth) queueDepth.delete(k);
}, 5 * 60 * 1000).unref?.();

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
      signal: AbortSignal.timeout(10_000),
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

function startLeaseHeartbeat() {
  if (leaseTimer || !lease) return;
  leaseTimer = setInterval(async () => {
    try {
      if (!(await lease.heartbeat())) {
        // A newer instance owns the lease. Disconnect and stand
        // down; reconnecting would restart the 440 fight. Poll for
        // the lease again in case that instance dies.
        console.error("lease lost to another instance, standing down");
        leaseHeld = false;
        connected = false;
        lastStage = "stood-down";
        endSocket(activeSock);
        activeSock = null;
        clearInterval(leaseTimer);
        leaseTimer = null;
        startWithRetry();
      }
    } catch (e) {
      console.error("lease heartbeat failed:", e.message);
    }
  }, 15_000);
}

async function start() {
  // Single-instance gate. If another instance holds the lease (old
  // deploy not dead yet), wait here instead of connecting and
  // starting a 440 fight. The old instance releases on SIGTERM, or
  // its lease expires within 45s. If the store is unreachable, fall
  // back to connecting without a lease rather than staying dead.
  if (lease && !leaseHeld) {
    for (;;) {
      try {
        if (await lease.acquireOnce()) { leaseHeld = true; break; }
        console.log("lease held by another instance, waiting to take over");
        lastStage = "waiting-lease";
      } catch (e) {
        console.error(`lease check failed (${e.message}), connecting without lease`);
        break;
      }
      await new Promise((r) => setTimeout(r, 5_000));
    }
    if (leaseHeld) {
      console.log(`lease acquired by instance ${instanceId.slice(0, 8)}`);
      startLeaseHeartbeat();
    }
  }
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
    let versionTimer;
    version = (await Promise.race([
      fetchLatestBaileysVersion().finally(() => clearTimeout(versionTimer)),
      new Promise((_, reject) => { versionTimer = setTimeout(() => reject(new Error("version fetch timeout")), 5_000); }),
    ])).version;
  } catch (e) {
    console.error(`Baileys version fetch failed (${e.message}), using bundled version.`);
  }
  // One socket at a time: a leftover socket from before a reconnect
  // fights the new one (440 connectionReplaced) and both go silent.
  endSocket(activeSock);
  const sock = makeWASocket({
    ...(version ? { version } : {}),
    auth: state,
    logger: pino({ level: "silent" }),
    // Baileys defaults are built for a desktop client, not a bot that
    // must answer or fail fast: defaultQueryTimeoutMs is 60s, so one
    // hung group-metadata or prekey query inside a group send held the
    // reply for a minute. transactionOpts retries a signal-store
    // commit 10 times with 3s gaps (30s+) inside sender-key
    // distribution. Both looked like typing, then ghost. Bound them.
    defaultQueryTimeoutMs: 10_000,
    connectTimeoutMs: 20_000,
    keepAliveIntervalMs: 25_000,
    transactionOpts: { maxCommitRetries: 2, delayBetweenTriesMs: 500 },
    retryRequestDelayMs: 250,
    maxMsgRetryCount: 2,
    // No history sync, no init-query storm, no online presence: the
    // bot only needs live messages. Less socket work, fewer hangs.
    syncFullHistory: false,
    fireInitQueries: false,
    markOnlineOnConnect: false,
    generateHighQualityLinkPreview: false,
    shouldIgnoreJid: (jid) => jid === "status@broadcast" || jid.endsWith("@newsletter"),
    // Group sends read participants from this cache instead of a live
    // metadata query on every reply. Refreshed on group events and
    // warmed on connect; stale entries fall through to a live fetch
    // inside Baileys, itself bounded by defaultQueryTimeoutMs.
    cachedGroupMetadata: async (jid) => {
      const hit = groupMetaCache.get(jid);
      if (hit && Date.now() - hit.at >= GROUP_META_TTL_MS) groupMetaCache.delete(jid);
      return hit && Date.now() - hit.at < GROUP_META_TTL_MS ? hit.meta : undefined;
    },
  });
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
      reconnectBackoffMs = 3_000;
      latestQr = null;
      lastError = null;
      console.log("Bot connected:", sock.user?.id, "authStore:", authStore);
      // Warm the group metadata cache so the first group reply does
      // not pay (or hang on) a live metadata query inside its send.
      withTimeout(sock.groupFetchAllParticipating(), 15_000, "group fetch")
        .then((groups) => {
          for (const [jid, meta] of Object.entries(groups || {})) {
            setGroupMeta(jid, meta);
          }
          console.log(`group metadata cached: ${groupMetaCache.size} groups`);
        })
        .catch((e) => console.error("group metadata warm failed:", e.message));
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
      // 440 connectionReplaced means another socket took the
      // pairing. Reconnecting at once kicks it back and the two
      // fight. Back off hard and let the lease sort ownership.
      const delay = code === 515 ? 500
        : code === DisconnectReason.connectionReplaced ? reconnectBackoffMs
        : 3000;
      if (code === DisconnectReason.connectionReplaced) {
        reconnectBackoffMs = Math.min(120_000, reconnectBackoffMs * 2);
        leaseHeld = false; // re-check lease before reconnecting
      }
      console.log(`Connection closed (${code ?? "?"}), reconnecting in ${Math.round(delay / 1000)}s`);
      scheduleRestart(delay);
    }
  });

  sock.ev.on("groups.update", (updates) => {
    for (const u of updates || []) {
      if (u.id) groupMetaCache.delete(u.id);
    }
  });
  sock.ev.on("group-participants.update", ({ id }) => {
    if (id) groupMetaCache.delete(id);
  });

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    if (type !== "notify") return;
    for (const msg of messages) {
      // Drop stale backlog. After a deploy fight WhatsApp redelivers
      // old messages; answering them minutes late (or trading on
      // them) is worse than silence. Anything from before this
      // process booted, or older than 90s, is dropped.
      const tsRaw = msg.messageTimestamp;
      const tsSec = typeof tsRaw === "object" && tsRaw !== null
        ? Number(tsRaw.low ?? tsRaw.toNumber?.() ?? 0)
        : Number(tsRaw || 0);
      if (tsSec > 0) {
        const ageMs = Date.now() - tsSec * 1000;
        if (tsSec * 1000 < startedAt - 10_000 || ageMs > 90_000) {
          droppedStale += 1;
          continue;
        }
      }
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
      // Cap per-member backlog. A member whose queue is already deep
      // is spamming or being redelivered; extra messages would only
      // answer late. Drop them instead of queueing ghost replies.
      if (totalQueued >= MAX_TOTAL_QUEUED || (queueDepth.get(queueKey) || 0) >= 6) {
        droppedQueue += 1;
        console.log(`queue full for member, dropping message ${id}`);
        continue;
      }
      queueDepth.set(queueKey, (queueDepth.get(queueKey) || 0) + 1);
      totalQueued += 1;
      const slim = slimMsg(msg);
      const enqueuedAt = Date.now();
      // Watchdog: one stuck message must never block this member forever.
      // Baileys sendMessage on a half-open socket can hang with no error,
      // which deadlocked the per-member queue: typing, then silence on
      // every later message from that member. 25s cap, then move on.
      const run = async () => {
        // Waited too long behind earlier messages: the moment has
        // passed. Skip instead of replying late.
        if (Date.now() - enqueuedAt > 45_000) {
          droppedQueue += 1;
          console.log(`dropping queued message ${id}, waited over 45s`);
          return;
        }
        let watchdog;
        await Promise.race([
          handleMessage(slim).finally(() => clearTimeout(watchdog)),
          new Promise((resolve) => {
            watchdog = setTimeout(() => {
              console.error(`queue watchdog: message ${id} exceeded 40s, releasing queue`);
              resolve();
            }, 26_000);
          }),
        ]);
      };
      const queued = (chatQueues.get(queueKey) || Promise.resolve()).then(run, run);
      chatQueues.set(queueKey, queued);
      queued.finally(() => {
        totalQueued = Math.max(0, totalQueued - 1);
        const depth = Math.max(0, (queueDepth.get(queueKey) || 1) - 1);
        if (depth) queueDepth.set(queueKey, depth); else queueDepth.delete(queueKey);
        if (chatQueues.get(queueKey) === queued) chatQueues.delete(queueKey);
      });
    }
  });

  async function handleMessage(msg) {
      let remoteJid = msg.key.remoteJid || "";
      let typing = null;
      const startTyping = () => {
        if (typing) return;
        sock.sendPresenceUpdate("composing", remoteJid).catch(() => {});
        typing = setInterval(() => {
          sock.sendPresenceUpdate("composing", remoteJid).catch(() => {});
        }, 4000);
      };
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
          lastStage = "tagged";
          startTyping();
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
            let lidTimer;
            const pn = await Promise.race([
              Promise.resolve(sock.signalRepository?.lidMapping?.getPNForLID(senderJid))
                .finally(() => clearTimeout(lidTimer)),
              new Promise((resolve) => { lidTimer = setTimeout(() => resolve(null), 2_000); }),
            ]);
            phone = phoneOf(pn);
          } catch {}
          console.log(`lid sender resolved=${!!phone}`);
        }
        lastMessageAt = Date.now();
        if (!phone) {
          // Group + unreadable number = silence (unlinked rule, no spam).
          if (!isGroup) await sendReply(sock, remoteJid, "I could not read your number. Try again.", { quoted: msg });
          return;
        }

        // 5s cooldown is ONLY for !markets spam — other commands must not
        // start the clock, or !trade then !markets gets silently dropped.
        const now = Date.now();
        if (/^!markets\b/i.test(text) || /^(show|list|see)?\s*(me\s+)?(the\s+)?markets\b/i.test(text)) {
          if (now - (lastReplyAt.get(phone) || 0) < 5000) return;
          lastReplyAt.set(phone, now);
        }

        startTyping();
        sock.readMessages([msg.key]).catch(() => {});
        lastStage = "api";
        let reply = await askApi(phone, text, msg.key.id, isGroup, quotedText, remoteJid);
        // Tagged/replied messages must never end in silence. A null reply
        // here means the API chose silence (duplicate or cooldown); the
        // runner already dedupes, so answer plainly instead of typing
        // and vanishing.
        if (!reply && isGroup) reply = "I heard you. Say that again, or reply \"show markets\".";
        if (reply) {
          lastStage = "send";
          sendAttempts += 1;
          const result = await sendReply(sock, remoteJid, reply, { quoted: msg });
          lastSendMs = result.ms;
          console.log(`send ok=${result.ok} via=${result.via} ms=${result.ms} group=${isGroup}`);
          if (result.ok) {
            lastReplyAtMs = Date.now();
            lastSendError = null;
            lastStage = "done";
          } else {
            sendFailures += 1;
            lastSendError = result.error;
            lastError = `send failed: ${result.error}`;
            lastStage = "send-failed";
            console.error("send failed both attempts:", result.error);
          }
        }
      } catch (e) {
        lastError = e.message;
        console.error("message error:", e.message);
        // Never fail silently: a 401 means the Render and Vercel secrets
        // don't match, anything else means the site/API is unreachable.
        // Naming it in the reply saves a round of guessing.
        try {
          const hint = /API 401/.test(e.message)
            ? "the bot secret in Render does not match the one in Vercel"
            : "UniPred did not answer";
          const result = await sendReply(
            sock,
            remoteJid,
            `I heard you, but ${hint}. Tell the admin. Your trade was not placed.`,
            { quotedMs: 5_000, plainMs: 5_000 },
          );
          console.log(`error reply ok=${result.ok} via=${result.via} ms=${result.ms}`);
        } catch {}
      } finally {
        // Typing must always stop, whatever stage failed. A stuck
        // composing presence is the hook the user kept seeing.
        if (typing) clearInterval(typing);
        if (remoteJid) sock.sendPresenceUpdate("paused", remoteJid).catch(() => {});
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
        lastStage, lastSendError, sendAttempts, sendFailures,
        groupMetaCached: groupMetaCache.size,
        memory: (() => { const m = process.memoryUsage(); return {
          rssMb: Math.round(m.rss / 1048576),
          heapUsedMb: Math.round(m.heapUsed / 1048576),
          heapTotalMb: Math.round(m.heapTotal / 1048576),
          externalMb: Math.round(m.external / 1048576),
        }; })(),
        cacheSizes: { seenIds: seenIds.size, lastReplyAt: lastReplyAt.size,
          queueDepth: queueDepth.size, totalQueued },
        lease: lease ? lease.stats() : null,
        droppedStale, droppedQueue,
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
let startInFlight = false;
async function startWithRetry() {
  if (startInFlight) return; // one start loop only, never two sockets
  startInFlight = true;
  let delay = 3_000;
  for (;;) {
    try {
      await start();
      startInFlight = false;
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

// Render sends SIGTERM to the old instance during a deploy. Release
// the lease and exit fast so the new instance takes over at once
// instead of waiting for expiry while both fight over WhatsApp.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, async () => {
    console.log(`${signal} received, releasing lease and exiting`);
    endSocket(activeSock);
    try {
      let releaseTimer;
      await Promise.race([
        Promise.resolve(lease?.release()).finally(() => clearTimeout(releaseTimer)),
        new Promise((r) => { releaseTimer = setTimeout(r, 2_000); }),
      ]);
    } catch {}
    process.exit(0);
  });
}

// Render's free tier spins down after 15 minutes without inbound HTTP
// traffic — and WhatsApp group messages are NOT inbound HTTP, so nothing
// would wake the bot. The pairing itself now lives in the database
// (auth.mjs), so a nap no longer forces a QR re-scan, but a sleeping bot
// still answers nothing. Pinging our own public URL every 5 minutes
// counts as inbound traffic and keeps it awake. One free service kept
// awake uses ~730 of the 750 free instance hours/month.
const SELF_URL = process.env.RENDER_EXTERNAL_URL;
const keepAlive = () => {
  if (SELF_URL) fetch(SELF_URL, { signal: AbortSignal.timeout(10_000) })
    .then((r) => r.body?.cancel())
    .catch((e) => console.error("keep-alive ping failed:", e.message));
  // Keep the Vercel function warm too. A cold route import was adding
  // seconds to the first reply after a quiet spell.
  if (SECRET) fetch(API, {
    method: "POST",
    headers: { "content-type": "application/json", "x-bot-secret": SECRET },
    body: JSON.stringify({ warm: true }),
    signal: AbortSignal.timeout(15_000),
  }).then((r) => r.body?.cancel()).catch(() => {});
};
keepAlive();
setInterval(keepAlive, 4 * 60 * 1000);
