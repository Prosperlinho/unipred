import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseWhatsAppAgent } from "@/lib/ai";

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
  // Members naturally type "/create room ..." after tagging the bot.
  const rawMsg = String(text ?? "").trim();
  const bang = rawMsg.startsWith("!");
  const msg = rawMsg.replace(/^[!\/]/, "").trim();
  const admin = createAdminClient();
  const reply = (t: string) => Response.json({ reply: t });
  const silent = () => Response.json({ reply: null });
  const RULES = "Commands (in group, no tag needed):\n!trade yes HOF26 4000\n!market Will ...? 3d\n!markets\n!room create Kingsmen\n!room join CODE\n!rooms\n!balance (DM only)\n!leaderboard [room]\n!info\n! → help\nOr tag @unipred and talk plain: \"Stephenie go win, put 2k\"";
  const codeOf = (m: { code?: string | null; question: string }) =>
    (m.code || m.question.replace(/[^a-z0-9 ]/gi, "").split(" ").filter((w) => w.length > 2).slice(0, 2).map((w) => w.slice(0, 3)).join("")).toUpperCase().slice(0, 8);
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: "Africa/Lagos", weekday: "short", hour: "numeric", minute: "2-digit" });
  const card = (m: MarketRow) => {
    const total = Number(m.stake_yes_kobo) + Number(m.stake_no_kobo);
    const yes = total > 0 ? Math.round((Number(m.stake_yes_kobo) / total) * 100) : 50;
    return `🏆 #${codeOf(m)}${m.roomName ? ` · ${m.roomName}` : ""}\n${m.question}\n\nYES ${yes}% · NO ${100 - yes}%\n⏰ Closes ${when(m.closes_at)}\n💰 Pool ₦${Math.round(total / 100).toLocaleString()} · ${m.traders ?? 0} traders\n\n!trade yes ${codeOf(m)} 500`;
  };

  // Group messages reach here only two ways (bot/bot.mjs enforces it):
  // a "!" command from anyone, or plain talk that tagged the bot. Untagged
  // casual chat never leaves the bot. Tagged plain talk goes to the agent
  // below — never to the loose trade parser, which once would have traded
  // a casual "yes I paid 5000" on the first open market.
  if (!cleanPhone || (!msg && !bang)) return reply("Send !markets to see open markets.");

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
  type MarketRow = { id: string; question: string; stake_yes_kobo: number; stake_no_kobo: number; closes_at: string; room_id: string | null; code: string | null; traders: number | null; roomName?: string };
  // Load the market list only for commands that need it (!markets / trade).
  // Loading it for every command added several DB round trips to !balance,
  // !room, link and help — that is most of the reply lag when many members
  // call the bot at once.
  const loadList = async (): Promise<MarketRow[]> => {
    const { data: markets } = await admin.from("markets").select("id,question,stake_yes_kobo,stake_no_kobo,closes_at,room_id,code,traders")
      .eq("status", "open").is("room_id", null).gt("closes_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(8);
      const list: MarketRow[] = [...(markets ?? [])];
    if (senderLink) {
      const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", senderLink.user_id).limit(20);
      const roomIds = (mem ?? []).map((r) => r.room_id);
      if (roomIds.length) {
        const [{ data: roomMarkets }, { data: roomRows }] = await Promise.all([
          admin.from("markets").select("id,question,stake_yes_kobo,stake_no_kobo,closes_at,room_id,code,traders")
            .eq("status", "open").in("room_id", roomIds).gt("closes_at", new Date().toISOString())
            .order("created_at", { ascending: false }).limit(8),
          admin.from("rooms").select("id,name").in("id", roomIds),
        ]);
        const roomName = new Map((roomRows ?? []).map((r) => [r.id, r.name]));
        for (const m of roomMarkets ?? []) list.push({ ...m, roomName: roomName.get(m.room_id ?? "") ?? "Room" });
      }
    }

    return list;
  };

  if (bang && !msg) return is_group && !senderLink ? silent() : reply(RULES);
  if (/^(markets|list|help)$/i.test(msg)) {
    if (is_group && !senderLink) return silent();
    const list = await loadList();
    return reply(list.length ? "📊 OPEN MARKETS\n\n" + list.map((m) => card(m)).join("\n\n") : "No open markets right now. Create one: !market Will ...? 3d");
  }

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
    return reply(`✅ Linked to @${prof?.username ?? "your account"}\n\n${RULES}`);
  }
  if (/^link\b/i.test(msg))
    return reply("To link: open unipred.site → Settings → WhatsApp trading, get your 6-digit code, then DM this bot: link 123456");

  const link = senderLink;
  if (!link) return is_group ? silent() : reply("Link your UniPred account first: unipred.site → Settings → WhatsApp trading, get your code, then DM this bot: link <code>");

  // Agent: tagged plain talk in a group trades directly when clear
  // (member's call, 2026-12-21: no confirm step). The model only parses;
  // every guard below is deterministic — linked member (checked above),
  // market must be in the sender's own list (main + rooms they belong to,
  // so room trades stay members-only), amount must literally appear in
  // their message, and low confidence asks instead of guessing with money.
  if (is_group && !bang) {
    const list = await loadList();
    let intent;
    try {
      intent = await parseWhatsAppAgent(msg, list.map((m) => {
        const total = Number(m.stake_yes_kobo) + Number(m.stake_no_kobo);
        return { code: codeOf(m), question: m.question, yesPercent: total > 0 ? Math.round((Number(m.stake_yes_kobo) / total) * 100) : 50 };
      }));
    } catch {
      return reply("Agent is slow right now — trade direct: !trade yes CODE 500 (see !markets)");
    }
    if (intent.action === "none") return silent();
    if (intent.action === "ask") return reply(intent.reply || "Which market and how much? Example: tag me \"Stephenie go win, put 2k\" — or !markets");
    const market = list.find((x) => codeOf(x) === intent.code);
    // Amount must be written by the member: 2000, 2,000, 2k or 1.5k.
    const written = [...msg.matchAll(/(?<![a-z0-9])(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/gi)]
      .map((x) => Number(x[1].replace(/,/g, "")) * (x[2] ? 1000 : 1));
    if (!market || !intent.outcome || intent.confidence < 0.8 || !written.includes(intent.amountNaira) || intent.amountNaira < 1)
      return reply(`Not sure I read that right — no trade placed. Say it like: tag me "Stephenie go win, put 2k" or use !trade yes ${market ? codeOf(market) : "CODE"} 500`);
    if (market.room_id) {
      const { data: mem } = await admin.from("room_members").select("room_id").eq("room_id", market.room_id).eq("user_id", link.user_id).maybeSingle();
      if (!mem) return reply("You're not in that room. Join first: !room join CODE");
    }
    const { data, error } = await admin.rpc("place_bet_for", {
      p_user: link.user_id, p_market: market.id, p_outcome: intent.outcome, p_amount_kobo: Math.round(intent.amountNaira * 100),
    });
    if (error) return reply(`❌ ${error.message}`);
    void data;
    const totalAfter = Number(market.stake_yes_kobo) + Number(market.stake_no_kobo) + intent.amountNaira * 100;
    const yesAfter = Math.round(((Number(market.stake_yes_kobo) + (intent.outcome === "YES" ? intent.amountNaira * 100 : 0)) / totalAfter) * 100);
    // Group confirmation never shows balance.
    return reply(`✅ ${intent.outcome} ₦${intent.amountNaira.toLocaleString()} on #${codeOf(market)} · YES now ${yesAfter}%`);
  }


  const createRoom = msg.match(/^(?:room create|create room)\s+(.{3,50})$/i);
  if (createRoom) {
    const { data, error } = await admin.rpc("create_room_for", { p_user: link.user_id, p_name: createRoom[1].trim() });
    if (error) return reply(`❌ ${error.message}`);
    const r = data as { id?: string; invite_code?: string };
    return reply(`✅ Room “${createRoom[1].trim()}” created.\nInvite code: ${r.invite_code ?? ""}\nJoin: !room join ${r.invite_code ?? ""}\nNew market: !market Will ...? 3d`);
  }
  const joinRoom = msg.match(/^(?:room join|join room)\s+([a-z0-9]{4,12})$/i);
  if (joinRoom) {
    const { error } = await admin.rpc("join_room_for", { p_user: link.user_id, p_code: joinRoom[1].toUpperCase() });
    if (error) return reply(`❌ ${error.message}`);
    return reply("✅ Joined the room. Send !rooms to see your rooms.");
  }
  if (/^rooms$/i.test(msg)) {
    const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", link.user_id).limit(10);
    const ids = (mem ?? []).map((r) => r.room_id);
    if (!ids.length) return reply("No rooms yet. Create one: !room create Hostel League");
    const { data: rms } = await admin.from("rooms").select("name,invite_code").in("id", ids);
    return reply((rms ?? []).map((r) => `🏠 ${r.name} · #${r.invite_code}`).join("\n"));
  }
  const createMarket = msg.match(/^(?:market|create market)(?:\s+in\s+(.+?)\s*:)?\s*(.{10,160})$/i);
  if (createMarket) {
    let room: { id: string; name: string } | null = null;
    if (createMarket[1]) {
      const wanted = createMarket[1].trim().replace(/[%_\\]/g, "\\$&");
      const { data: candidates } = await admin.from("rooms").select("id,name,owner_id")
        .ilike("name", wanted).order("created_at", { ascending: false }).limit(10);
      room = (candidates ?? []).find((r) => r.owner_id === link.user_id) ?? (candidates ?? [])[0] ?? null;
      if (!room) return reply(`No room named “${createMarket[1].trim()}”. Send !rooms to see yours.`);
    } else {
      const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", link.user_id).order("joined_at", { ascending: false }).limit(1);
      if (mem?.length) {
        const { data: r } = await admin.from("rooms").select("id,name").eq("id", mem[0].room_id).maybeSingle();
        room = r;
      }
      if (!room) return reply("Create a room first: !room create Kingsmen");
    }
    let q = createMarket[2].trim();
    let minutes = 24 * 60;
    const timeMatch = q.match(/\s+(\d+)\s*(m|h|d|w)$/i);
    if (timeMatch) {
      const n = Number(timeMatch[1]); const unit = timeMatch[2].toLowerCase();
      minutes = unit === "m" ? n : unit === "h" ? n * 60 : unit === "d" ? n * 1440 : n * 10080;
      q = q.slice(0, timeMatch.index).trim();
    }
    if (!q.endsWith("?")) q += "?";
    const { data: created, error } = await admin.rpc("room_market_for", { p_user: link.user_id, p_room: room.id, p_question: q, p_minutes: minutes });
    if (error) return reply(`❌ ${error.message}`);
    const marketId = (created as { id?: string })?.id;
    let code = codeOf({ question: q });
    if (marketId) {
      for (let i = 0; i < 5; i++) {
        const { error: codeErr } = await admin.from("markets").update({ code }).eq("id", marketId);
        if (!codeErr) break;
        code = codeOf({ question: q }) + Math.floor(10 + Math.random() * 90);
      }
    }
    const closes = new Date(Date.now() + minutes * 60_000).toISOString();
    return reply(card({ id: marketId ?? "", question: q, stake_yes_kobo: 0, stake_no_kobo: 0, closes_at: closes, room_id: room.id, code, traders: 0, roomName: room.name } as MarketRow));
  }

  if (/^info$/i.test(msg))
    return reply("UniPred is a campus prediction market: predict YES or NO on real events — NELFUND, exams, NEPA, H.O.F — trade with your balance, collect when you're right. This bot lets you do it inside WhatsApp: !markets · !trade yes CODE 500 · tag me and talk normal.");
  const lb = msg.match(/^leaderboard(?:\s+#?(.+))?$/i);
  if (lb) {
    let room: { id: string; name: string; invite_code: string } | null = null;
    if (lb[1]) {
      const wanted = lb[1].trim();
      const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", link.user_id).limit(20);
      const ids = (mem ?? []).map((r) => r.room_id);
      const { data: rms } = ids.length ? await admin.from("rooms").select("id,name,invite_code").in("id", ids) : { data: [] };
      const matches = (rms ?? []).filter((r) => r.invite_code.toUpperCase() === wanted.toUpperCase() || r.name.toLowerCase() === wanted.toLowerCase());
      if (!matches.length) return reply(`No room “${wanted}” among yours. Send !rooms.`);
      if (matches.length > 1 && !matches.some((r) => r.invite_code.toUpperCase() === wanted.toUpperCase()))
        return reply(`Two rooms named ${wanted} — use code:\n` + matches.map((r) => `!leaderboard #${r.invite_code}`).join("\n"));
      room = matches.find((r) => r.invite_code.toUpperCase() === wanted.toUpperCase()) ?? matches[0];
    }
    if (!room) {
      const { data } = await admin.rpc("leaderboard", { p_period: "week", p_school: null, p_limit: 10 });
      const rows = (data ?? []) as { rank: number; username: string; profit_kobo: number }[];
      return reply(rows.length
        ? "🏆 LEADERBOARD — this week\n" + rows.map((r) => `${r.rank}. @${r.username} · +₦${Math.round(Number(r.profit_kobo) / 100).toLocaleString()}`).join("\n")
        : "🏆 LEADERBOARD — this week\nNo profits yet. Trade: !markets");
    }
    const { data: roomMarkets } = await admin.from("markets").select("id").eq("room_id", room.id).eq("status", "resolved");
    const mIds = (roomMarkets ?? []).map((m) => m.id);
    if (!mIds.length) return reply(`🏆 ${room.name} — no resolved markets yet.`);
    const { data: ledger } = await admin.from("ledger").select("user_id,amount_kobo").in("market_id", mIds)
      .in("kind", ["trade_buy", "trade_sell", "payout", "refund"]);
    const profit = new Map<string, number>();
    for (const l of ledger ?? []) profit.set(l.user_id, (profit.get(l.user_id) ?? 0) + Number(l.amount_kobo));
    const ranked = [...profit.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 10);
    if (!ranked.length) return reply(`🏆 ${room.name} — no profits yet.`);
    const { data: profs } = await admin.from("profiles").select("id,username").in("id", ranked.map(([id]) => id));
    const name = new Map((profs ?? []).map((x) => [x.id, x.username]));
    return reply(`🏆 ${room.name} LEADERBOARD\n` + ranked.map(([id, v], i) => `${i + 1}. @${name.get(id) ?? "member"} · +₦${Math.round(v / 100).toLocaleString()}`).join("\n"));
  }

  if (/^balance$/i.test(msg)) {
    if (is_group) return reply("DM me 'balance' privately — balances stay private.");
    const [{ data: p }, { data: w }] = await Promise.all([
      admin.from("profiles").select("username").eq("id", link.user_id).maybeSingle(),
      admin.from("wallets").select("balance_kobo").eq("user_id", link.user_id).maybeSingle(),
    ]);
    return reply(p ? `@${p.username} balance: ₦${(Number(w?.balance_kobo ?? 0) / 100).toLocaleString()}` : "Account not found.");
  }

  if (/^trade\b/i.test(msg) && !/^trade\s+(yes|no)\s+#?[a-z0-9]{2,10}\s+\d[\d,]*$/i.test(msg))
    return reply("Format: !trade yes HOF26 4000");
  const tradeCmd = msg.match(/^trade\s+(yes|no)\s+#?([a-z0-9]{2,10})\s+(\d[\d,]*)$/i);
  // A malformed !trade must error, never fall through to the loose parser:
  // "!trade yes HOF26" (no amount) used to read 26 as the amount and trade
  // the first open market. Loose form now also requires an explicit market.
  if (/^trade\b/i.test(msg) && !tradeCmd) return reply("Try: !trade yes HOF26 4000 — or !markets");
  const m = tradeCmd || (bang ? msg.match(/^(yes|no)\s+(\d[\d,]*)\s+on\s+#?([a-z0-9]{2,10}|\d+)$/i) : null);
  if (!m) return is_group && !bang ? silent() : reply("Try: !trade yes HOF26 4000 — or !markets");
  const outcome = m[1].toUpperCase();
  const amount = Number((tradeCmd ? m[3] : m[2]).replace(/,/g, ""));
  const ref = tradeCmd ? m[2] : m[3];
  const list = await loadList();
  const market = ref && /^\d+$/.test(ref) ? list[Number(ref) - 1] : ref ? list.find((x) => codeOf(x) === ref.toUpperCase()) : list[0];
  if (!market) return reply(`No open market ${ref ? "#" + ref.toUpperCase() : ""} for you. Send !markets. Room markets need membership: !room join CODE`);
  if (!amount || amount < 1) return reply("Amount too small. Example: !trade yes HOF26 4000");
  if (market.room_id) {
    const { data: mem } = await admin.from("room_members").select("room_id").eq("room_id", market.room_id).eq("user_id", link.user_id).maybeSingle();
    if (!mem) return reply("You're not in that room. Join first: !room join CODE");
  }

  const { data, error } = await admin.rpc("place_bet_for", {
    p_user: link.user_id, p_market: market.id, p_outcome: outcome, p_amount_kobo: Math.round(amount * 100),
  });
  if (error) return reply(`❌ ${error.message}`);
  const bal = Number((data as { balance_kobo?: number })?.balance_kobo ?? 0) / 100;
  const totalAfter = Number(market.stake_yes_kobo) + Number(market.stake_no_kobo) + amount * 100;
  const yesAfter = Math.round(((Number(market.stake_yes_kobo) + (outcome === "YES" ? amount * 100 : 0)) / totalAfter) * 100);
  return reply(is_group
    ? `✅ ${outcome} ₦${amount.toLocaleString()} on #${codeOf(market)} · YES now ${yesAfter}%`
    : `✅ ${outcome} ₦${amount.toLocaleString()} on #${codeOf(market)} · YES now ${yesAfter}%\nBalance: ₦${bal.toLocaleString()}`);
}
