// Persistent WhatsApp pairing for the UniPred bot.
//
// Render's free tier wipes the local filesystem on every redeploy and
// spin-down, which used to kill the WhatsApp pairing (auth/) and force a
// fresh QR scan with the spare number each time. This store keeps the
// Baileys auth state in UniPred's own database instead, through the
// secret-gated /api/whatsapp/auth endpoint, so one QR scan survives
// redeploys and restarts.
//
// Values are encrypted here, in the bot, with AES-256-GCM under a key
// derived from WHATSAPP_BOT_SECRET before they leave the process. The
// database only ever holds ciphertext, and row keys are hashes, so a
// database leak alone cannot take over the bot number or reveal who it
// has sessions with. Anyone holding the bot secret already controls the
// bot API, so this adds no new trusted party.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { BufferJSON, initAuthCreds, proto } from "@whiskeysockets/baileys";

export async function useRemoteAuthState({ apiUrl, secret, fetchImpl = fetch }) {
  const authUrl = `${apiUrl.replace(/\/$/, "")}/auth`;
  const key = createHash("sha256").update(`unipred-whatsapp-auth-v1:${secret}`).digest();

  const encrypt = (value) => {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const body = Buffer.concat([
      cipher.update(JSON.stringify(value, BufferJSON.replacer), "utf8"),
      cipher.final(),
    ]);
    return [iv, cipher.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
  };

  const decrypt = (stored) => {
    const [iv, tag, body] = stored.split(".").map((s) => Buffer.from(s, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const text = Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
    return JSON.parse(text, BufferJSON.reviver);
  };

  // Row keys are hashes: signal session ids contain phone numbers and
  // group ids, which should not sit in the database in plain text.
  const rowKey = (type, id) =>
    id === undefined ? type : `${type}:${createHash("sha256").update(String(id)).digest("hex")}`;

  async function call(payload, { attempts = 2, timeoutMs = 4_000 } = {}) {
    let lastError;
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const res = await fetchImpl(authUrl, {
          method: "POST",
          headers: { "content-type": "application/json", "x-bot-secret": secret },
          body: JSON.stringify(payload),
          // No timeout here was a root cause of typing-then-ghost: one
          // hung Vercel/Supabase call blocked the whole write queue,
          // keys.set in the send path, and flush() before restart.
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) throw new Error(`auth API ${res.status}`);
        return await res.json();
      } catch (e) {
        lastError = e;
        if (attempt < attempts - 1) await new Promise((r) => setTimeout(r, 500));
      }
    }
    throw lastError;
  }

  const cache = new Map(); // rowKey -> decrypted value | null (known absent)
  // LRU cap (Render 512MB): signal sessions accumulate for every
  // participant/device ever seen and previously never evicted, which
  // OOM-restarted the bot 2026-12-30. Creds pinned; evicted rows are
  // refetched on miss in readRows below.
  const CACHE_MAX = 500;
  const PINNED = new Set(["creds"]);
  function cacheGet(k) {
    if (!cache.has(k)) return undefined;
    const v = cache.get(k);
    cache.delete(k); cache.set(k, v); // touch: most-recently-used
    return v;
  }
  function cacheSet(k, v) {
    if (cache.has(k)) cache.delete(k);
    cache.set(k, v);
    while (cache.size > CACHE_MAX) {
      let evicted = false;
      for (const oldest of cache.keys()) {
        if (!PINNED.has(oldest)) { cache.delete(oldest); evicted = true; break; }
      }
      if (!evicted) break;
    }
  }

  async function readRows(rowKeys) {
    const missing = rowKeys.filter((k) => !cache.has(k));
    if (missing.length) {
      // Single short attempt: a cache miss can sit inside a group
      // send (new participant session). Two 4s tries there read as
      // typing, then ghost. A failed read returns absent and Baileys
      // re-fetches the session from WhatsApp instead.
      let entries = {};
      try {
        ({ entries } = await call({ action: "get", keys: missing }, { attempts: 1, timeoutMs: 1_500 }));
      } catch (e) {
        console.error("auth read failed, treating as absent:", e.message);
        return rowKeys.map((k) => cacheGet(k) ?? null);
      }
      for (const k of missing) {
        const stored = entries?.[k];
        try { cacheSet(k, stored ? decrypt(stored) : null); }
        catch { cacheSet(k, null); }
      }
    }
    return rowKeys.map((k) => cacheGet(k));
  }

  // Writes are coalesced and serialised. Baileys fires keys.set for
  // every signal session it touches: decrypting one busy group message
  // and encrypting one group reply can mean dozens of calls. The old
  // one-HTTP-POST-per-call queue fell minutes behind, and because
  // keys.set waited up to 2.5s each inside the send path, group sends
  // timed out at 10s, retried, timed out again, and every queued
  // message hit the 35s watchdog (Render logs 2026-12-23 22:15).
  // Now: cache updates synchronously, entries merge into one pending
  // batch, one POST per batch, and keys.set never waits on HTTP.
  // Only creds writes wait (pairing protection after a QR scan).
  let writeQueue = Promise.resolve();
  let pendingEntries = {};
  let pendingWaiters = [];
  let flushTimer = null;
  let writesFlushed = 0;
  let lastWriteMs = null;
  let lastWriteError = null;

  function flushPending() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = null; }
    const entries = pendingEntries;
    const waiters = pendingWaiters;
    pendingEntries = {};
    pendingWaiters = [];
    if (!Object.keys(entries).length) { waiters.forEach((w) => w()); return writeQueue; }
    const run = writeQueue.then(async () => {
      const t0 = Date.now();
      await call({ action: "set", entries });
      writesFlushed += 1;
      lastWriteMs = Date.now() - t0;
      lastWriteError = null;
    }, async () => {
      const t0 = Date.now();
      await call({ action: "set", entries });
      writesFlushed += 1;
      lastWriteMs = Date.now() - t0;
      lastWriteError = null;
    });
    writeQueue = run.catch((e) => {
      lastWriteError = e.message;
      console.error("auth write failed:", e.message);
    });
    writeQueue.then(() => waiters.forEach((w) => w()));
    return writeQueue;
  }

  function enqueue(task) {
    const run = writeQueue.then(task, task);
    writeQueue = run.catch((e) => {
      lastWriteError = e.message;
      console.error("auth write failed:", e.message);
    });
    return writeQueue;
  }

  function writeRows(entries, waitMs = 0) {
    const encrypted = {};
    for (const [k, v] of Object.entries(entries)) {
      cacheSet(k, v);
      encrypted[k] = v === null ? null : encrypt(v);
    }
    Object.assign(pendingEntries, encrypted);
    const landed = new Promise((resolve) => pendingWaiters.push(resolve));
    if (flushTimer) clearTimeout(flushTimer);
    // Creds writes flush at once; session writes batch for 200ms.
    flushTimer = setTimeout(flushPending, waitMs > 0 ? 0 : 200);
    if (!waitMs) return Promise.resolve();
    let timer;
    return Promise.race([
      landed.finally(() => clearTimeout(timer)),
      new Promise((resolve) => { timer = setTimeout(resolve, waitMs); }),
    ]);
  }

  // Preload every stored row into cache in one call. Group sends need
  // signal sessions for many participants; a cache miss per session
  // meant an HTTP round trip inside encryption, which is how sends
  // hung past their cap. After preload, keys.get is memory-only.
  // Probe doubles as migration check: 503 means table not run yet and
  // the caller falls back to local files.
  try {
    const { entries } = await call({ action: "list" });
    for (const [k, stored] of Object.entries(entries || {})) {
      try { cacheSet(k, decrypt(stored)); } catch { cacheSet(k, null); }
    }
    console.log(`Pairing store preloaded ${cache.size} rows.`);
  } catch (e) {
    if (!/auth API 400/.test(e.message)) throw e;
    // Older website without list action: fall through to creds probe.
    console.error("auth list unsupported, using per-key reads.");
  }
  const [storedCreds] = await readRows([rowKey("creds")]);
  const creds = storedCreds || initAuthCreds();
  if (!storedCreds) await writeRows({ [rowKey("creds")]: creds }, 2_500);

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          // Never throw into Baileys: a throw here aborts the send
          // mid-encryption with no reply at all.
          let values;
          try {
            values = await readRows(ids.map((id) => rowKey(type, id)));
          } catch (e) {
            console.error("keys.get failed, returning empty:", e.message);
            return {};
          }
          const data = {};
          ids.forEach((id, i) => {
            let value = values[i];
            if (type === "app-state-sync-key" && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            if (value !== null && value !== undefined) data[id] = value;
          });
          return data;
        },
        set: async (data) => {
          const entries = {};
          for (const type of Object.keys(data)) {
            for (const [id, value] of Object.entries(data[type] || {})) {
              entries[rowKey(type, id)] = value || null;
            }
          }
          if (Object.keys(entries).length) await writeRows(entries);
        },
        clear: async () => {
          cache.clear();
          pendingEntries = {};
          await enqueue(() => call({ action: "clear" }));
        },
      },
    },
    saveCreds: async () => {
      await writeRows({ [rowKey("creds")]: creds }, 2_500);
    },
    stats: () => ({
      cachedRows: cache.size,
      cacheMax: CACHE_MAX,
      pendingWrites: Object.keys(pendingEntries).length,
      writesFlushed,
      lastWriteMs,
      lastWriteError,
    }),
    clearAll: async () => {
      cache.clear();
      pendingEntries = {};
      await enqueue(() => call({ action: "clear" }));
    },
    // Resolves when every queued auth write has landed, capped at 10s
    // so a stuck write can never block a restart forever.
    flush: () => {
      let timer;
      return Promise.race([
        flushPending().finally(() => clearTimeout(timer)),
        new Promise((resolve) => { timer = setTimeout(resolve, 10_000); }),
      ]);
    },
  };
}
