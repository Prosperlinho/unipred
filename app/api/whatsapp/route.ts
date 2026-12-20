import { createAdminClient } from "@/lib/supabase/admin";

/** WhatsApp group bot endpoint. Auth: x-bot-secret header = WHATSAPP_BOT_SECRET. */
export async function POST(req: Request) {
  if (!process.env.WHATSAPP_BOT_SECRET || req.headers.get("x-bot-secret") !== process.env.WHATSAPP_BOT_SECRET)
    return Response.json({ error: "unauthorized" }, { status: 401 });
  const { phone, text } = await req.json().catch(() => ({}));
  const cleanPhone = String(phone ?? "").replace(/\D/g, "");
  const msg = String(text ?? "").trim();
  const admin = createAdminClient();
  const reply = (t: string) => Response.json({ reply: t });

  const { data: markets } = await admin.from("markets").select("id,question,stake_yes_kobo,stake_no_kobo,closes_at")
    .eq("status", "open").gt("closes_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(8);
  const list = markets ?? [];

  if (/^(markets|list|help)$/i.test(msg))
    return reply(list.length ? list.map((m, i) => `${i + 1}. ${m.question}`).join("\n") + "\n\nTrade: YES 500 on 1  ·  Balance: balance" : "No open markets right now.");

  const linkCmd = msg.match(/^link\s+@?([a-z0-9_.-]+)$/i);
  if (linkCmd) {
    const { data: prof } = await admin.from("profiles").select("id,username").ilike("username", linkCmd[1]).maybeSingle();
    if (!prof) return reply(`No UniPred user @${linkCmd[1]}. Check the username and try again.`);
    await admin.from("whatsapp_links").upsert({ phone: cleanPhone, user_id: prof.id });
    return reply(`✅ Linked to @${prof.username}. Send 'markets' or trade: YES 500 on 1`);
  }
  const { data: link } = await admin.from("whatsapp_links").select("user_id").eq("phone", cleanPhone).maybeSingle();
  if (!link) return reply("Link your UniPred account first: open unipred.site, log in, then DM this bot: link <your username>");

  if (/^balance$/i.test(msg)) {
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
  return reply(`✅ ${outcome} ₦${amount.toLocaleString()} placed on “${market.question}”\nBalance: ₦${bal.toLocaleString()}`);
}
