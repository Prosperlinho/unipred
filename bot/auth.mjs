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

  async function call(payload) {
    let lastError;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetchImpl(authUrl, {
          method: "POST",
          headers: { "content-type": "application/json", "x-bot-secret": secret },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw new Error(`auth API ${res.status}`);
        return await res.json();
      } catch (e) {
        lastError = e;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
      }
    }
    throw lastError;
  }

  const cache = new Map(); // rowKey -> decrypted value | null (known absent)

  async function readRows(rowKeys) {
    const missing = rowKeys.filter((k) => !cache.has(k));
    if (missing.length) {
      const { entries } = await call({ action: "get", keys: missing });
      for (const k of missing) {
        const stored = entries?.[k];
        cache.set(k, stored ? decrypt(stored) : null);
      }
    }
    return rowKeys.map((k) => cache.get(k));
  }

  async function writeRows(entries) {
    // entries: { rowKey: value | null } — null deletes.
    const encrypted = {};
    for (const [k, v] of Object.entries(entries)) {
      cache.set(k, v);
      encrypted[k] = v === null ? null : encrypt(v);
    }
    await call({ action: "set", entries: encrypted });
  }

  // Probe first: if the table/migration is not there yet the endpoint
  // answers 503 and the caller falls back to local files, so deploying
  // this before running the SQL is no worse than today.
  const [storedCreds] = await readRows([rowKey("creds")]);
  const creds = storedCreds || initAuthCreds();
  if (!storedCreds) await writeRows({ [rowKey("creds")]: creds });

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const values = await readRows(ids.map((id) => rowKey(type, id)));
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
          await call({ action: "clear" });
        },
      },
    },
    saveCreds: async () => {
      await writeRows({ [rowKey("creds")]: creds });
    },
    clearAll: async () => {
      cache.clear();
      await call({ action: "clear" });
    },
  };
}
