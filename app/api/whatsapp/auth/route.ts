import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Durable storage for the WhatsApp bot's Baileys auth state, so the
 * pairing survives Render redeploys/spin-downs instead of needing a
 * fresh QR scan each time. Auth: x-bot-secret = WHATSAPP_BOT_SECRET,
 * same as /api/whatsapp.
 *
 * The bot encrypts every value (AES-256-GCM, key derived from the bot
 * secret) before sending it and hashes row keys, so this table holds
 * only ciphertext under opaque keys. This route never sees plaintext
 * session material.
 *
 * Answers 503 when migration 0040 has not been run yet, so the bot can
 * fall back to local files instead of crash-looping.
 */
export async function POST(req: Request) {
  if (!process.env.WHATSAPP_BOT_SECRET || req.headers.get("x-bot-secret") !== process.env.WHATSAPP_BOT_SECRET)
    return Response.json({ error: "unauthorized" }, { status: 401 });

  const body = await req.json().catch(() => ({}));
  const admin = createAdminClient();
  const table = "whatsapp_bot_auth";

  if (body.action === "get") {
    const keys = Array.isArray(body.keys) ? body.keys.map(String).slice(0, 500) : [];
    if (!keys.length) return Response.json({ entries: {} });
    const { data, error } = await admin.from(table).select("key,value").in("key", keys);
    if (error) return Response.json({ error: "auth store unavailable" }, { status: 503 });
    const entries: Record<string, string> = {};
    for (const row of data ?? []) entries[row.key] = row.value;
    return Response.json({ entries });
  }

  if (body.action === "list") {
    // Boot preload: bot caches every row so signal-session reads in
    // the send path never wait on HTTP. Secret-gated, ciphertext only.
    const { data, error } = await admin.from(table).select("key,value").limit(2000);
    if (error) return Response.json({ error: "auth store unavailable" }, { status: 503 });
    const entries: Record<string, string> = {};
    for (const row of data ?? []) entries[row.key] = row.value;
    return Response.json({ entries });
  }

  if (body.action === "set") {
    const raw = body.entries && typeof body.entries === "object" ? body.entries : {};
    const upserts = [];
    const deletes = [];
    for (const [key, value] of Object.entries(raw).slice(0, 500)) {
      if (value === null) deletes.push(key);
      else if (typeof value === "string" && value.length <= 200_000)
        upserts.push({ key, value, updated_at: new Date().toISOString() });
    }
    if (upserts.length) {
      const { error } = await admin.from(table).upsert(upserts, { onConflict: "key" });
      if (error) return Response.json({ error: "auth store unavailable" }, { status: 503 });
    }
    if (deletes.length) {
      const { error } = await admin.from(table).delete().in("key", deletes);
      if (error) return Response.json({ error: "auth store unavailable" }, { status: 503 });
    }
    return Response.json({ ok: true });
  }

  if (body.action === "clear") {
    // Logged-out pairing: wipe everything so the next start shows a
    // fresh QR instead of retrying dead credentials forever.
    const { error } = await admin.from(table).delete().neq("key", "");
    if (error) return Response.json({ error: "auth store unavailable" }, { status: 503 });
    return Response.json({ ok: true });
  }

  return Response.json({ error: "unknown action" }, { status: 400 });
}
