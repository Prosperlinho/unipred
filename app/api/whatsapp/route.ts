import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * WhatsApp group bot endpoint. Auth: x-bot-secret header = WHATSAPP_BOT_SECRET.
 * Linking requires a one-time code the member generates in Settings while
 * logged in — a username alone must never link a number to an account,
 * or anyone in the group could trade with someone else's balance.
 */
export async function POST(req: Request) {
  if (!process.env.WHATSAPP_BOT_SECRET || req.headers.get("x-bot-secret") !== process.env.WHATSAPP_BOT_SECRET)
    return Response.json({ error: "unauthorized" }, { status: 401 });
  const { phone, text, message_id, is_group } = await req.json().catch(() => ({}));
  const cleanPhone = String(phone ?? "").replace(/\D/g, "");
  const msg = String(text ?? "").trim();
  const admin = createAdminClient();
  const reply = (t: string) => Response.json({ reply: t });

  if (!cleanPhone || !msg) return reply("Send 'markets' to see open markets.");

  // Redelivered WhatsApp messages must never act twice.
  if (message_id) {
    const { error } = await admin
      .from("whatsapp_processed_messages")
      .insert({ message_id: String(message_id).slice(0, 200) });
    if (error) return Response.json({ reply: null });
  }

  // Room questions must not leak into everyone's list: the admin client
  // bypasses RLS, and only room members may bet on them. Main markets come
  // first (same numbers for everyone), then the sender's own room markets,
  // labelled with the room name.
  const { data: senderLink } = await admin.from("whatsapp_links").select("user_id").eq("phone", cleanPhone).maybeSingle();
  const { data: markets } = await admin.from("markets").select("id,question,stake_yes_kobo,stake_no_kobo,closes_at,room_id")
    .eq("status", "open").is("room_id", null).gt("closes_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(8);
  type MarketRow = NonNullable<typeof markets>[number] & { roomName?: string };
  const list: MarketRow[] = [...(markets ?? [])];
  if (senderLink) {
    const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", senderLink.user_id).limit(20);
    const roomIds = (mem ?? []).map((r) => r.room_id);
    if (roomIds.length) {
      const [{ data: roomMarkets }, { data: roomRows }] = await Promise.all([
        admin.from("markets").select("id,question,stake_yes_kobo,stake_no_kobo,closes_at,room_id")
          .eq("status", "open").in("room_id", roomIds).gt("closes_at", new Date().toISOString())
          .order("created_at", { ascending: false }).limit(8),
        admin.from("rooms").select("id,name").in("id", roomIds),
      ]);
      const roomName = new Map((roomRows ?? []).map((r) => [r.id, r.name]));
      for (const m of roomMarkets ?? []) list.push({ ...m, roomName: roomName.get(m.room_id ?? "") ?? "Room" });
    }
  }

  if (/^(markets|list|help)$/i.test(msg))
    return reply(list.length
      ? list.map((m, i) => {
          const total = Number(m.stake_yes_kobo) + Number(m.stake_no_kobo);
          const yesPct = total > 0 ? Math.round((Number(m.stake_yes_kobo) / total) * 100) : 50;
          return `${i + 1}. ${m.roomName ? `[${m.roomName}] ` : ""}${m.question} (YES ${yesPct}%)`;
        }).join("\n") + "\n\nTrade: YES 500 on 1  ·  Balance: balance (DM)\nRooms: create room <name> · rooms · join room <code>"
      : "No open markets right now.");

  const linkCmd = msg.match(/^(?:link\s+)?<?(\d{6})>?$/i);
  if (linkCmd) {
    const codeHash = createHash("sha256").update(linkCmd[1]).digest("hex");
    const { data: code } = await admin
      .from("whatsapp_link_codes")
      .select("user_id, expires_at, used_at")
      .eq("code_hash", codeHash)
      .maybeSingle();
    if (!code || code.used_at || new Date(code.expires_at).getTime() < Date.now())
      return reply("That code is wrong or expired. Get a fresh one: unipred.site → Settings → WhatsApp trading.");
    await admin.from("whatsapp_link_codes").update({ used_at: new Date().toISOString() }).eq("code_hash", codeHash);
    // One number per account: relinking replaces the old number.
    await admin.from("whatsapp_links").delete().eq("user_id", code.user_id).neq("phone", cleanPhone);
    const { error } = await admin.from("whatsapp_links").upsert({ phone: cleanPhone, user_id: code.user_id });
    if (error) return reply("Linking failed. Get a fresh code in Settings and try again.");
    const { data: prof } = await admin.from("profiles").select("username").eq("id", code.user_id).maybeSingle();
    return reply(`✅ Linked to @${prof?.username ?? "your account"}. Send 'markets' or trade: YES 500 on 1`);
  }
  if (/^link\b/i.test(msg))
    return reply("To link: open unipred.site → Settings → WhatsApp trading, get your 6-digit code, then DM this bot: link 123456");

  const link = senderLink;
  if (!link) return reply("Link your UniPred account first: unipred.site → Settings → WhatsApp trading, get your code, then DM this bot: link <code>");


  const createRoom = msg.match(/^create room\s+(.{3,50})$/i);
  if (createRoom) {
    const { data, error } = await admin.rpc("create_room_for", { p_user: link.user_id, p_name: createRoom[1].trim() });
    if (error) return reply(`❌ ${error.message}`);
    const r = data as { id?: string; invite_code?: string };
    return reply(`✅ Room “${createRoom[1].trim()}” created. Invite code: ${r.invite_code ?? ""}\nOthers join with: @unipred join room ${r.invite_code ?? ""}\nCreate a market: @unipred create market in ${createRoom[1].trim()}: Will ...?`);
  }
  const joinRoom = msg.match(/^join room\s+([a-z0-9]{4,12})$/i);
  if (joinRoom) {
    const { error } = await admin.rpc("join_room_for", { p_user: link.user_id, p_code: joinRoom[1].toUpperCase() });
    if (error) return reply(`❌ ${error.message}`);
    return reply("✅ Joined the room. Send 'rooms' to see your rooms.");
  }
  if (/^rooms$/i.test(msg)) {
    const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", link.user_id).limit(10);
    const ids = (mem ?? []).map((r) => r.room_id);
    if (!ids.length) return reply("No rooms yet. Create one: @unipred create room Hostel League");
    const { data: rms } = await admin.from("rooms").select("name,invite_code").in("id", ids);
    return reply((rms ?? []).map((r, i) => `${i + 1}. ${r.name} (code ${r.invite_code})`).join("\n"));
  }
  const createMarket = msg.match(/^create market in\s+(.+?)\s*:\s*(.{10,160})$/i);
  if (createMarket) {
    // Room names aren't unique — prefer the sender's own newest room with
    // that name instead of failing when two rooms share it.
    const wanted = createMarket[1].trim().replace(/[%_\\]/g, "\\$&");
    const { data: candidates } = await admin.from("rooms").select("id,name,owner_id")
      .ilike("name", wanted).order("created_at", { ascending: false }).limit(10);
    const room = (candidates ?? []).find((r) => r.owner_id === link.user_id) ?? (candidates ?? [])[0];
    if (!room) return reply(`No room named “${createMarket[1].trim()}”. Send 'rooms' to see yours.`);
    const q = createMarket[2].trim().endsWith("?") ? createMarket[2].trim() : createMarket[2].trim() + "?";
    const { error } = await admin.rpc("room_market_for", { p_user: link.user_id, p_room: room.id, p_question: q });
    if (error) return reply(`❌ ${error.message}`);
    return reply(`✅ Market created in ${room.name}: “${q}”\nCloses in 24 hours. Members: @unipred markets — it shows labelled [${room.name}], then YES 500 on <its number>.`);
  }

  if (/^balance$/i.test(msg)) {
    if (is_group) return reply("DM me 'balance' privately — balances stay private.");
    const [{ data: p }, { data: w }] = await Promise.all([
      admin.from("profiles").select("username").eq("id", link.user_id).maybeSingle(),
      admin.from("wallets").select("balance_kobo").eq("user_id", link.user_id).maybeSingle(),
    ]);
    return reply(p ? `@${p.username} balance: ₦${(Number(w?.balance_kobo ?? 0) / 100).toLocaleString()}` : "Account not found.");
  }

  const m = msg.match(/\b(yes|no)\b[^0-9]*(\d[\d,]*)\b(?:[^0-9]*\bon\s+(\d+))?/i) || msg.match(/(\d[\d,]*)\b[^a-z]*(yes|no)\b(?:[^0-9]*\bon\s+(\d+))?/i);
  if (!m) return reply("Try: YES 500 on 1 — or send 'markets' to see open markets.");
  const outcome = (m[1].toLowerCase() === "yes" || m[1].toLowerCase() === "no" ? m[1] : m[2]).toUpperCase();
  const amount = Number((m[1].toLowerCase() === "yes" || m[1].toLowerCase() === "no" ? m[2] : m[1]).replace(/,/g, ""));
  const idx = Number(m[3] ?? 1) - 1;
  const market = list[idx];
  if (!market) return reply(`No market #${idx + 1}. Send 'markets' first.`);
  if (!amount || amount < 1) return reply("Amount too small. Example: YES 500 on 1");

  const { data, error } = await admin.rpc("place_bet_for", {
    p_user: link.user_id, p_market: market.id, p_outcome: outcome, p_amount_kobo: Math.round(amount * 100),
  });
  if (error) return reply(`❌ ${error.message}`);
  const bal = Number((data as { balance_kobo?: number })?.balance_kobo ?? 0) / 100;
  return reply(is_group ? `✅ ${outcome} ₦${amount.toLocaleString()} placed on “${market.question}”` : `✅ ${outcome} ₦${amount.toLocaleString()} placed on “${market.question}”\nBalance: ₦${bal.toLocaleString()}`);
}
