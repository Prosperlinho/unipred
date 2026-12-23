// Single-instance lease for the UniPred WhatsApp bot.
//
// Render deploys overlap: the new instance starts before the old one
// is killed. Both connect to WhatsApp with the same pairing, WhatsApp
// kicks one with 440 (connectionReplaced), that one reconnects in 3s
// and kicks the other. The two fight, replies ghost, and the message
// backlog queues behind the fight (Render logs 2026-12-23 23:58).
//
// The lease lives in the same secret-gated auth store as the pairing
// (row key "instance-lease", plain JSON, no session material). Only
// the lease holder may open a WhatsApp socket. A new deploy waits for
// the old instance to release (SIGTERM) or for the lease to expire,
// then takes over. An instance that loses the lease stands down.
//
// Acquire is write-then-verify with a jitter pause: if two instances
// race an expired lease, the last writer wins and the loser sees a
// foreign id on re-read and backs off instead of connecting.

export function createLease({
  apiUrl,
  secret,
  instanceId,
  fetchImpl = fetch,
  ttlMs = 45_000,
  verifyDelayMs = 800,
  log = console.log,
}) {
  const authUrl = `${apiUrl.replace(/\/$/, "")}/auth`;
  const KEY = "instance-lease";
  let held = false;
  let owner = null; // "self" | "other" | null
  let expiresAt = null;

  async function call(payload) {
    const res = await fetchImpl(authUrl, {
      method: "POST",
      headers: { "content-type": "application/json", "x-bot-secret": secret },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) throw new Error(`lease API ${res.status}`);
    return res.json();
  }

  async function read() {
    const { entries } = await call({ action: "get", keys: [KEY] });
    const raw = entries?.[KEY];
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.id === "string" && typeof parsed.exp === "number") return parsed;
    } catch {}
    return null;
  }

  async function write(exp) {
    await call({
      action: "set",
      entries: { [KEY]: JSON.stringify({ id: instanceId, exp }) },
    });
  }

  // One acquire attempt. Returns true when this instance holds the
  // lease. Throws when the store is unreachable; the caller decides
  // whether to wait or fall back to connecting without a lease.
  async function acquireOnce() {
    const now = Date.now();
    const current = await read();
    if (current && current.id !== instanceId && current.exp > now) {
      held = false;
      owner = "other";
      expiresAt = current.exp;
      return false;
    }
    await write(now + ttlMs);
    await new Promise((r) => setTimeout(r, verifyDelayMs + Math.random() * 400));
    const verify = await read();
    if (verify && verify.id === instanceId) {
      held = true;
      owner = "self";
      expiresAt = verify.exp;
      return true;
    }
    held = false;
    owner = verify ? "other" : null;
    expiresAt = verify?.exp ?? null;
    log("lease race lost, standing down");
    return false;
  }

  // Renew while held. Returns false when another instance owns an
  // unexpired lease: this instance must disconnect and stand down.
  async function heartbeat() {
    const now = Date.now();
    const current = await read();
    if (current && current.id !== instanceId && current.exp > now) {
      held = false;
      owner = "other";
      expiresAt = current.exp;
      return false;
    }
    await write(now + ttlMs);
    held = true;
    owner = "self";
    expiresAt = now + ttlMs;
    return true;
  }

  async function release() {
    if (!held) return;
    held = false;
    owner = null;
    expiresAt = null;
    await call({ action: "set", entries: { [KEY]: null } });
  }

  return {
    acquireOnce,
    heartbeat,
    release,
    stats: () => ({ held, owner, expiresAt, instanceId: instanceId.slice(0, 8) }),
  };
}
