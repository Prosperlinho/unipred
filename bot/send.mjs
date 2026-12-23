// Bounded WhatsApp sending for the UniPred bot.
//
// A group send is the most fragile step in the runner: Baileys fetches
// group metadata, distributes sender keys and encrypts for every
// participant device before anything leaves. Any of those queries can
// hang on a half-open socket. The old code raced one quoted send at
// 20s and, on timeout, sent nothing at all: typing, then ghost.
//
// Policy here: every attempt has a hard cap, a failed or timed-out
// quoted send falls back to one plain unquoted send, and the caller
// always learns the outcome so it can stop typing and log the stage.
// Duplicate guard: a timeout means the ack hung, not that the message
// failed. Screenshot 2026-12-24 showed the quoted reply landing, then
// the plain fallback repeating it. So a timeout is treated as
// delivered and never resent. Only a definite send error falls back.

export function withTimeout(promise, ms, label) {
  let timer;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(timer)),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timeout after ${ms}ms`)), ms);
    }),
  ]);
}

export async function sendReply(sock, jid, text, { quoted = null, quotedMs = 8_000, plainMs = 6_000, log = console.log } = {}) {
  const t0 = Date.now();
  if (quoted) {
    try {
      await withTimeout(sock.sendMessage(jid, { text }, { quoted }), quotedMs, "quoted send");
      return { ok: true, via: "quoted", ms: Date.now() - t0 };
    } catch (e) {
      if (/timeout after/.test(e.message)) {
        log(`quoted send ack timed out, treating as delivered, no duplicate fallback`);
        return { ok: true, via: "quoted-timeout", ms: Date.now() - t0 };
      }
      log(`quoted send failed (${e.message}), trying plain unquoted`);
    }
  }
  try {
    await withTimeout(sock.sendMessage(jid, { text }), plainMs, "plain send");
    return { ok: true, via: "plain", ms: Date.now() - t0 };
  } catch (e) {
    if (/timeout after/.test(e.message)) {
      log(`plain send ack timed out, treating as delivered`);
      return { ok: true, via: "plain-timeout", ms: Date.now() - t0 };
    }
    return { ok: false, via: "plain", ms: Date.now() - t0, error: e.message };
  }
}
