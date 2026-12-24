import { createHash } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { parseWhatsAppAgent } from "@/lib/ai";
import { env } from "@/lib/env";
import { researchTopic } from "@/lib/news";
import { tradeWording } from "@/lib/wording";
import { deterministicSmallTalk, deterministicWhatsAppIntent, founderReply, isCloseTradeIntent, matchRoom, normalizeRoomName, parseClearTrade, parsePendingFollowUp, quotedQuestionCode, formatUsdc, writtenAmountsNaira, normalizeUsdcAmounts } from "@/lib/whatsappParse";

// 5s markets cooldown, best-effort per server instance (bot also enforces).
const lastMarketsAt = new Map<string, number>();

// Pending clarifying-question state, keyed phone|chat. DB table
// whatsapp_pending_intents (migration 0039) is the durable store; this
// in-memory copy keeps the flow working before the migration is run
// and if a DB write fails. 10-minute expiry either way.
type PendingIntent = { user_id: string; market_id: string | null; code: string | null; outcome: "YES" | "NO" | null; amount_naira: number | null; expires_at: string };
const pendingMemory = new Map<string, PendingIntent>();
// Conversation memory per member + chat (last 12 turns, 6 hours) and
// per group (last 8 exchanges, 2 hours). In-memory best-effort: a cold
// server instance starts fresh, which only loses context, never money.
const chatMemory = new Map<string, { at: number; turns: { role: "member" | "unipred"; text: string }[] }>();
const groupMemory = new Map<string, { at: number; turns: { role: "member" | "unipred"; text: string }[] }>();
let newsCache: { at: number; key: string; headlines: string[] } | null = null;
// Short-TTL caches. Every DB round trip is felt in the group, so the
// sender link (60s), main market list (15s) and weekly leaderboard
// (30s) are reused across warm invocations. Money paths stay fresh:
// place_bet_for is authoritative, room membership is rechecked before
// any room trade, and linking invalidates the sender cache at once.
const linkCache = new Map<string, { at: number; userId: string | null; isAdmin: boolean }>();
let mainMarketsCache: { at: number; rows: Record<string, unknown>[] } | null = null;
let leaderboardCache: { at: number; rows: { rank: number; username: string; profit_kobo: number }[] } | null = null;
// Per-member market list cache (20s). Plain talk used to refetch room
// memberships, room markets and room names before every model call.
// That was 2 to 3 database round trips of pure waiting. Display and
// agent context can be 20s old. Money stays safe: place_bet_for is
// authoritative and room membership is rechecked before a room trade.
const listCache = new Map<string, { at: number; rows: MarketRowCache[] }>();
// Last time the site link was suggested per chat, so steering a
// drifting conversation back never turns into link spam.
const lastSiteLinkAt = new Map<string, number>();
const walletReminded = new Set<string>();
type MarketRowCache = Record<string, unknown> & { roomName?: string };

/**
 * WhatsApp group bot endpoint. Auth: x-bot-secret header = WHATSAPP_BOT_SECRET.
 * Linking requires a one-time code the member generates in Settings while
 * logged in — a username alone must never link a number to an account,
 * or anyone in the group could trade with someone else's balance.
 */
export async function POST(req: Request) {
  // Catch-all: any throw below used to become a 500, the runner then
  // sent its error hint or nothing, and the group saw typing then
  // ghost. A plain reply always beats silence. No secrets in logs.
  try {
    return await handlePost(req);
  } catch (e) {
    console.error("[whatsapp] route error:", e instanceof Error ? e.message : "unknown");
    return Response.json({ reply: "I hit a problem just now. No trade was placed. Reply \"show markets\" or try again in a minute." });
  }
}

async function handlePost(req: Request) {
  const t0 = Date.now();
  const stages: Record<string, number> = {};
  let lastMark = t0;
  let linkedForLog: boolean | null = null;
  const mark = (stage: string) => { const now = Date.now(); stages[stage] = now - lastMark; lastMark = now; };
  const logTiming = (outcome: string) => console.info("[whatsapp timing]", JSON.stringify({ stage: "total", ms: Date.now() - t0, stages, outcome, linked: linkedForLog }));
  if (!process.env.WHATSAPP_BOT_SECRET || req.headers.get("x-bot-secret") !== process.env.WHATSAPP_BOT_SECRET)
    return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  // Bot keep-warm ping (every 5 min): importing this route is the cold
  // cost, so answering here keeps the function warm for real messages.
  if (body?.warm) {
    // Prefetch the two public caches so the first real message after a
    // quiet spell does not pay the database round trips either.
    try {
      const warmAdmin = createAdminClient();
      const cols = "id,question,stake_yes_kobo,stake_no_kobo,closes_at,room_id,code,traders,engine,pool_yes,pool_no,volume_kobo";
      const [markets, board] = await Promise.all([
        warmAdmin.from("markets").select(cols).eq("status", "open").is("room_id", null)
          .gt("closes_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(8),
        warmAdmin.rpc("leaderboard", { p_period: "week", p_school: null, p_limit: 10 }),
      ]);
      if (markets.data) mainMarketsCache = { at: Date.now(), rows: markets.data as Record<string, unknown>[] };
      if (board.data) leaderboardCache = { at: Date.now(), rows: board.data as { rank: number; username: string; profit_kobo: number }[] };
    } catch { /* warm is best effort */ }
    return Response.json({ ok: true, botModel: env.anthropicBotModel, anthropicConfigured: Boolean(env.anthropicApiKey), time: new Date().toISOString() });
  }
  const { phone, text, message_id, is_group, quoted_text, chat_id } = body;
  const quotedCode = quotedQuestionCode(String(quoted_text ?? ""));
  const cleanPhone = String(phone ?? "").replace(/\D/g, "");
  // Conversation state is per member + chat: a pending question in
  // Kingsmen must not be answered by a "yes" in another group/DM.
  const chatKey = chat_id ? createHash("sha256").update(String(chat_id)).digest("hex").slice(0, 32) : (is_group ? "group" : "dm");
  const pendingKey = `${cleanPhone}|${chatKey}`;
  const remember = (memberText: string, botText: string) => {
    const cur = chatMemory.get(pendingKey);
    const turns = [...(cur && Date.now() - cur.at < 6 * 60 * 60_000 ? cur.turns : []),
      { role: "member" as const, text: memberText.slice(0, 240) },
      { role: "unipred" as const, text: botText.slice(0, 240) }].slice(-12);
    chatMemory.set(pendingKey, { at: Date.now(), turns });
    if (chatMemory.size > 500) chatMemory.delete(chatMemory.keys().next().value as string);
    if (is_group) {
      const g = groupMemory.get(chatKey);
      const gTurns = [...(g && Date.now() - g.at < 2 * 60 * 60_000 ? g.turns : []),
        { role: "member" as const, text: memberText.slice(0, 160) },
        { role: "unipred" as const, text: botText.slice(0, 200) }].slice(-16);
      groupMemory.set(chatKey, { at: Date.now(), turns: gTurns });
      if (groupMemory.size > 200) groupMemory.delete(groupMemory.keys().next().value as string);
    }
  };
  const history = () => {
    const cur = chatMemory.get(pendingKey);
    return cur && Date.now() - cur.at < 6 * 60 * 60_000 ? cur.turns : [];
  };
  const groupHistory = () => {
    if (!is_group) return [];
    const cur = groupMemory.get(chatKey);
    return cur && Date.now() - cur.at < 2 * 60 * 60_000 ? cur.turns : [];
  };
  // Site link steering (2026-12-24): suggest the page when it helps,
  // never spam it. Suppressed for 30 minutes per chat after a send,
  // and while a recent bot turn in memory already carries it.
  // Register/link guidance always carries the full link. That is the
  // one place a member must not have to guess the address.
  const SITE_LINK = "https://unipred.site";
  const siteLinkRecent = () =>
    Date.now() - (lastSiteLinkAt.get(chatKey) || 0) < 30 * 60_000
    || [...history(), ...groupHistory()].some((t) => t.role === "unipred" && t.text.includes("unipred.site"));
  const siteLine = () => {
    if (siteLinkRecent()) return "";
    lastSiteLinkAt.set(chatKey, Date.now());
    if (lastSiteLinkAt.size > 500) lastSiteLinkAt.delete(lastSiteLinkAt.keys().next().value as string);
    return `\n\nFull page here: ${SITE_LINK}`;
  };
  // Model chat replies may carry the link when steering. Mark it sent
  // so the next replies stay clean. If it was already sent recently,
  // strip the link sentence instead of repeating it.
  const guardSiteLink = (text: string) => {
    if (!text.includes("unipred.site")) return text;
    if (!siteLinkRecent()) { lastSiteLinkAt.set(chatKey, Date.now()); return text; }
    const stripped = text
      .replace(/[^.!?\n]*https?:\/\/unipred\.site[^.!?\n]*[.!?]?/gi, "")
      .replace(/\n{3,}/g, "\n\n").replace(/[ \t]+/g, " ").trim();
    return stripped || "Reply \"show markets\" and we start from there.";
  };
  // Fresh headlines only when the question needs them. Cached 10 min,
  // raced at 2.5s so news can never make the bot ghost.
  const freshNews = async (question: string): Promise<string[]> => {
    if (!/\b(news|latest|gist|what happened|update|nelfund|asuu|university|campus|election|bitcoin|crypto|football|match)\b/i.test(question)) return [];
    const key = question.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(" ").filter((w) => w.length > 3).slice(0, 5).join(" ");
    if (newsCache && newsCache.key === key && Date.now() - newsCache.at < 10 * 60_000) return newsCache.headlines;
    try {
      const items = await Promise.race([
        researchTopic(question, 5),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("news timeout")), 2500)),
      ]);
      const headlines = items.map((i) => `${i.title} (${i.feedName})`).slice(0, 5);
      newsCache = { at: Date.now(), key, headlines };
      return headlines;
    } catch { return []; }
  };
  // Members naturally type "/create room ..." after tagging the bot.
  const rawMsg = String(text ?? "").trim();
  const bang = rawMsg.startsWith("!");
  let msg = rawMsg.replace(/^[!\/]/, "").trim();
  const admin = createAdminClient();
  // Voice rule (2026-12-23): plain, short, no em dashes, no emojis.
  // Model and database text passes through here so neither can leak
  // the old Meta-AI style back into the group.
  const cleanVoice = (t: string) => tradeWording(t)
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, "")
    .replace(/\s*[\u2014\u2013]\s*/g, ". ")
    .replace(/\bfolks\b/gi, "everyone")
    .replace(/\bvibe\b/gi, "plan")
    .replace(/\bhype up\b/gi, "show")
    .replace(/\bhype\b/gi, "push")
    .replace(/\.\s*\./g, ".")
    .replace(/[ \t]+/g, " ")
    .replace(/ \n/g, "\n")
    .trim();
  const reply = (t: string) => { logTiming("reply"); return Response.json({ reply: cleanVoice(t) }); };
  const silent = () => { logTiming("silent"); return Response.json({ reply: null }); };
  const RULES = "Wanna trade? Reply or tag me and talk normal.\n\"show markets\"\nReply to a card: \"buy yes $5\"\n\"create market: will our department win Friday? 3d\"\n\"who is winning?\"\n\"my rooms\"\nDM \"balance\" for your balance. Balances stay private here.\n\nHeads up. If you talk trade with me, I place it straight away. No confirmation.\nBackup commands still work. !markets, !trade yes CODE $5\nFull page: https://unipred.site";
  const baseCode = (question: string) =>
    question.replace(/[^a-z0-9 ]/gi, "").split(" ").filter((w) => w.length > 2).slice(0, 2).map((w) => w.slice(0, 3)).join("").toUpperCase().slice(0, 6) || "MKT";
  const codeOf = (m: { code?: string | null; question: string }) =>
    (m.code || baseCode(m.question)).toUpperCase().slice(0, 8);
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { timeZone: "Africa/Lagos", weekday: "short", hour: "numeric", minute: "2-digit" });
  // AMM markets never touch stake_yes/no_kobo (buy_shares moves pool_yes/
  // pool_no shares and volume_kobo), so stake-based cards showed every AMM
  // market at 50/50 with "Pool ₦0" even after trades. Price AMM from the
  // share pools — P(YES) = pool_no / (pool_yes + pool_no), as in lib/amm.ts
  // — and label the money line as traded volume, not a pot.
  const yesPct = (m: MarketRow) => {
    if (m.engine === "amm") {
      const total = Number(m.pool_yes) + Number(m.pool_no);
      return total > 0 ? Math.round((Number(m.pool_no) / total) * 100) : 50;
    }
    const total = Number(m.stake_yes_kobo) + Number(m.stake_no_kobo);
    return total > 0 ? Math.round((Number(m.stake_yes_kobo) / total) * 100) : 50;
  };
  const yesAfterPct = (m: MarketRow, outcome: string, amountNaira: number) => {
    if (m.engine === "amm" && Number(m.pool_yes) > 0 && Number(m.pool_no) > 0) {
      const sets = (amountNaira * 100) / 10_000; // ₦100 mints one set, fee ignored for display
      const k = Number(m.pool_yes) * Number(m.pool_no);
      const yes = outcome === "YES" ? k / (Number(m.pool_no) + sets) : Number(m.pool_yes) + sets;
      const no = outcome === "YES" ? Number(m.pool_no) + sets : k / (Number(m.pool_yes) + sets);
      return Math.round((no / (yes + no)) * 100);
    }
    const total = Number(m.stake_yes_kobo) + Number(m.stake_no_kobo) + amountNaira * 100;
    return total > 0 ? Math.round(((Number(m.stake_yes_kobo) + (outcome === "YES" ? amountNaira * 100 : 0)) / total) * 100) : 50;
  };
  const card = (m: MarketRow) => {
    const yes = yesPct(m);
    const money = m.engine === "amm"
      ? `Traded ${formatUsdc(Number(m.volume_kobo ?? 0) / 100)}. ${m.traders ?? 0} traders.`
      : `Pool ${formatUsdc((Number(m.stake_yes_kobo) + Number(m.stake_no_kobo)) / 100)}. ${m.traders ?? 0} traders.`;
    return `#${codeOf(m)}${m.roomName ? ` (${m.roomName})` : ""}\n${m.question}\n\nYES ${yes}%. NO ${100 - yes}%.\nCloses ${when(m.closes_at)}.\n${money}\n\nReply "buy yes $5" to trade.`;
  };

  // Group messages reach here only two ways (bot/bot.mjs enforces it):
  // a "!" command from anyone, or plain talk that tagged the bot. Untagged
  // casual chat never leaves the bot. Tagged plain talk goes to the agent
  // below — never to the loose trade parser, which once would have traded
  // a casual "yes I paid 5000" on the first open market.
  if (!cleanPhone || (!msg && !bang)) return reply("Reply \"show markets\" to see open markets.");

  // Redelivered WhatsApp messages must never act twice. The dedupe
  // insert and the sender-link lookup are independent, so they run in
  // parallel. This saves one full DB round trip on every message.
  const cachedLink = linkCache.get(cleanPhone);
  const linkFresh = cachedLink && Date.now() - cachedLink.at < 60_000;
  // Dedupe write only where a duplicate could move money or state.
  // Chat and view replies are deduped in the bot runner by message id.
  // Skipping this write saves a database round trip on most messages.
  const actionable = bang || /\b(buy|trade|stake|put|create|join|link)\b/i.test(msg)
    || /^(yes|no|yeah|nah)\b/i.test(msg) || /\d/.test(msg);
  const [dedupe, linkRow] = await Promise.all([
    message_id && actionable
      ? admin.from("whatsapp_processed_messages").insert({ message_id: String(message_id).slice(0, 200) })
      : Promise.resolve({ error: null }),
    linkFresh
      ? Promise.resolve({ data: cachedLink.userId ? { user_id: cachedLink.userId } : null })
      : admin.from("whatsapp_links").select("user_id").eq("phone", cleanPhone).maybeSingle(),
  ]);
  // Only a real duplicate (unique violation) is silent. Any other dedupe
  // error used to return reply:null too, so the bot showed typing and
  // then said nothing on every actionable message. Log and continue:
  // the runner dedupes by message id as well.
  if (dedupe.error && dedupe.error.code === "23505") { logTiming("duplicate"); return Response.json({ reply: null }); }
  if (dedupe.error) console.error("whatsapp dedupe insert failed, continuing:", dedupe.error.message);
  mark("dedupe_link");
  const senderLink = linkRow.data;
  linkedForLog = Boolean(senderLink);
  // Founder recognition (2026-12-24): Digital Dealer is recognised
  // only when the linked account carries profiles.is_admin. Never
  // from a chat claim, a username, or a hardcoded number. The flag
  // rides the 60s link cache, so it costs one extra query per phone
  // per minute at most. Recognition is context only. It grants no
  // extra money or admin actions in chat.
  let senderIsAdmin = linkFresh ? Boolean(cachedLink?.isAdmin) : false;
  if (!linkFresh) {
    if (senderLink) {
      const { data: prof } = await admin.from("profiles").select("is_admin").eq("id", senderLink.user_id).maybeSingle();
      senderIsAdmin = Boolean(prof?.is_admin);
    }
    linkCache.set(cleanPhone, { at: Date.now(), userId: senderLink?.user_id ?? null, isAdmin: senderIsAdmin });
    if (linkCache.size > 1000) linkCache.delete(linkCache.keys().next().value as string);
  }
  const isFounder = Boolean(senderLink && senderIsAdmin);
  type MarketRow = { id: string; question: string; stake_yes_kobo: number; stake_no_kobo: number; closes_at: string; room_id: string | null; code: string | null; traders: number | null; engine: string | null; pool_yes: number | null; pool_no: number | null; volume_kobo: number | null; roomName?: string };
  const MARKET_COLS = "id,question,stake_yes_kobo,stake_no_kobo,closes_at,room_id,code,traders,engine,pool_yes,pool_no,volume_kobo";
  // Main markets created on the web/admin/AI paths have code = null, so the
  // question-derived fallback collided ("Will Bitcoin…" twice = #WILBIT
  // twice) and a reply/trade by code could hit the wrong market. Assign a
  // stored unique code (base + id suffix) the first time such a market is
  // listed; the unique index on upper(code) arbitrates races. Migration
  // 0038 backfills + assigns on insert so this becomes a no-op.
  const ensureCodes = async (list: MarketRow[]): Promise<MarketRow[]> => {
    const seen = new Set<string>();
    for (const m of list) {
      if (m.code && !seen.has(m.code.toUpperCase())) { seen.add(m.code.toUpperCase()); continue; }
      const base = baseCode(m.question);
      const hex = m.id.replace(/[^a-z0-9]/gi, "").toUpperCase();
      const candidates = [0, 2, 4, 6, 8].map((i) => (base + hex.slice(i, i + 2)).slice(0, 8));
      candidates.push((base + Math.floor(10 + Math.random() * 90)).slice(0, 8));
      for (const candidate of candidates) {
        if (seen.has(candidate)) continue;
        const { error } = await admin.from("markets").update({ code: candidate }).eq("id", m.id).is("code", null);
        if (!error) { m.code = candidate; seen.add(candidate); break; }
      }
      if (!m.code) m.code = candidates[0];
      seen.add(m.code.toUpperCase());
    }
    return list;
  };
  // Load the market list only for commands that need it (!markets / trade).
  // Loading it for every command added several DB round trips to !balance,
  // !room, link and help — that is most of the reply lag when many members
  // call the bot at once.
  const loadListFresh = async (): Promise<MarketRow[]> => {
    // Main markets and the sender's room memberships are independent.
    // Fetch both at once. Main list is cached 15s (display prices only.
    // Trades recheck membership and place_bet_for does the money math).
    const mainFresh = mainMarketsCache && Date.now() - mainMarketsCache.at < 15_000;
    const [mainRes, memRes] = await Promise.all([
      mainFresh
        ? Promise.resolve({ data: mainMarketsCache!.rows })
        : admin.from("markets").select(MARKET_COLS)
          .eq("status", "open").is("room_id", null).gt("closes_at", new Date().toISOString()).order("created_at", { ascending: false }).limit(8),
      senderLink
        ? admin.from("room_members").select("room_id").eq("user_id", senderLink.user_id).limit(20)
        : Promise.resolve({ data: [] as { room_id: string }[] }),
    ]);
    if (!mainFresh) mainMarketsCache = { at: Date.now(), rows: (mainRes.data ?? []) as Record<string, unknown>[] };
    const list: MarketRow[] = (mainRes.data ?? []).map((m) => ({ ...(m as MarketRow) }));
    if (senderLink) {
      const roomIds = (memRes.data ?? []).map((r) => r.room_id);
      if (roomIds.length) {
        const [{ data: roomMarkets }, { data: roomRows }] = await Promise.all([
          admin.from("markets").select(MARKET_COLS)
            .eq("status", "open").in("room_id", roomIds).gt("closes_at", new Date().toISOString())
            .order("created_at", { ascending: false }).limit(8),
          admin.from("rooms").select("id,name").in("id", roomIds),
        ]);
        const roomName = new Map((roomRows ?? []).map((r) => [r.id, r.name]));
        for (const m of roomMarkets ?? []) list.push({ ...m, roomName: roomName.get(m.room_id ?? "") ?? "Room" });
      }
    }

    const ensured = await ensureCodes(list);
    if (mainMarketsCache) {
      const codeById = new Map(ensured.map((m) => [m.id, m.code]));
      for (const row of mainMarketsCache.rows) if (!row.code && codeById.get(String(row.id))) row.code = codeById.get(String(row.id));
    }
    return ensured;
  };
  const loadList = async (): Promise<MarketRow[]> => {
    const key = senderLink?.user_id ?? "public";
    const hit = listCache.get(key);
    if (hit && Date.now() - hit.at < 20_000) {
      mark("load_list_cache");
      return hit.rows.map((m) => ({ ...(m as unknown as MarketRow) }));
    }
    const rows = await loadListFresh();
    mark("load_list");
    listCache.set(key, { at: Date.now(), rows: rows as unknown as MarketRowCache[] });
    if (listCache.size > 500) listCache.delete(listCache.keys().next().value as string);
    return rows;
  };
  // Weekly leaderboard, cached 30s. It is a read-only display.
  const weeklyLeaderboard = async () => {
    if (leaderboardCache && Date.now() - leaderboardCache.at < 30_000) return leaderboardCache.rows;
    const { data } = await admin.rpc("leaderboard", { p_period: "week", p_school: null, p_limit: 10 });
    const rows = (data ?? []) as { rank: number; username: string; profit_kobo: number }[];
    leaderboardCache = { at: Date.now(), rows };
    return rows;
  };
  // Agent context stays small. Quoted market first, then newest.
  // Eight short rows beat sixteen long ones for speed and cost.
  const agentMarkets = (list: MarketRow[]) =>
    [...list].sort((a, b) => Number(codeOf(b) === quotedCode) - Number(codeOf(a) === quotedCode))
      .slice(0, 6).map((m) => ({ code: codeOf(m), question: m.question.slice(0, 80), yesPercent: yesPct(m), closes: when(m.closes_at), traders: m.traders ?? 0, volumeNaira: Math.round(Number(m.volume_kobo ?? 0) / 100), room: m.roomName }));

  // Smart tools, deterministic and free. Compare, recommend, payout and
  // amount sizing answer from live prices without a model call, so they
  // stay fast and protect Sonnet credits. Suggestions never guarantee.
  const smartReply = (list: MarketRow[]): string | null => {
    const mentioned = [...msg.toUpperCase().matchAll(/#?\b([A-Z][A-Z0-9]{2,9})\b/g)]
      .map((x) => list.find((m) => codeOf(m) === x[1])).filter(Boolean) as MarketRow[];
    const unique = [...new Map(mentioned.map((m) => [m.id, m])).values()];
    const quoted = quotedCode ? list.find((m) => codeOf(m) === quotedCode) : undefined;
    const describe = (m: MarketRow) => `#${codeOf(m)} YES ${yesPct(m)}%, ${m.traders ?? 0} traders, closes ${when(m.closes_at)}`;
    if (/\b(compare|versus|vs|which is better|better market)\b/i.test(msg) && unique.length >= 2) {
      const [a, b] = unique;
      const active = (m: MarketRow) => (m.traders ?? 0) * 1000 + Number(m.volume_kobo ?? 0) / 100;
      const stronger = active(a) >= active(b) ? a : b;
      return `${describe(a)}.\n${describe(b)}.\n#${codeOf(stronger)} has the stronger crowd signal. Price near 50% is still uncertain, so use a small amount. No market here is a sure thing.`;
    }
    if (/\b(recommend|suggest|best value|which market should|what should i trade|where should i put)\b/i.test(msg) && list.length) {
      const ranked = [...list].filter((m) => yesPct(m) >= 20 && yesPct(m) <= 80)
        .sort((a, b) => ((b.traders ?? 0) - (a.traders ?? 0)) || (Number(b.volume_kobo ?? 0) - Number(a.volume_kobo ?? 0))).slice(0, 2);
      const picks = ranked.length ? ranked : list.slice(0, 2);
      return `Look at these first.\n${picks.map(describe).join("\n")}\nMore traders means stronger crowd signal, not a guarantee. Start small. Reply to a card with "buy yes 2000" only if you agree with the side.`;
    }
    const payout = msg.match(/\b(?:payout|how much (?:will|would) i (?:win|make|collect)|if i (?:put|stake|buy))\b[^.]{0,50}?(\d[\d,]*(?:\.\d+)?)\s*(k)?/i);
    const target = unique[0] ?? quoted;
    if (payout && target) {
      const amount = Number(payout[1].replace(/,/g, "")) * (payout[2] ? 1000 : 1);
      const side = /\bno\b/i.test(msg) ? "NO" : "YES";
      const price = side === "YES" ? yesPct(target) : 100 - yesPct(target);
      const win = price > 0 ? Math.round(amount / (price / 100)) : 0;
      return `About ${formatUsdc(win)} if ${side} wins on #${codeOf(target)} at ${price}%. That is before fees and price movement. If ${side} loses, the ${formatUsdc(amount)} is gone.`;
    }
    if (/\b(how much should i (?:stake|put|trade)|amount size|risk management|all in)\b/i.test(msg))
      return "Do not go all in. Start with money you can lose without pain. Many traders use 1% to 2% of balance per market. A 90% price can still lose.";
    return null;
  };

  // Resolve a room the sender belongs to, by invite code or name.
  // Members-only: a room the sender is not in is never listed or leaked.
  // "kingsmen room" / "the kingsmen group" resolve to the room named
  // "kingsmen" (trailing room/group/chat is how people talk, not part
  // of the name), with a unique fuzzy fallback. Duplicate names ask
  // for the invite code instead of guessing. See lib/whatsappParse.ts.
  const resolveRoom = async (wantedRaw: string) => {
    const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", senderLink!.user_id).limit(20);
    const ids = (mem ?? []).map((r) => r.room_id);
    const { data: rms } = ids.length ? await admin.from("rooms").select("id,name,invite_code").in("id", ids) : { data: [] };
    return matchRoom(rms ?? [], wantedRaw);
  };
  const roomMarketsReply = async (wanted: string) => {
    const { room, error } = await resolveRoom(wanted);
    if (!room) return reply(error!);
    const { data } = await admin.from("markets").select(MARKET_COLS)
      .eq("status", "open").eq("room_id", room.id).gt("closes_at", new Date().toISOString())
      .order("created_at", { ascending: false }).limit(8);
    const list = await ensureCodes((data ?? []).map((m) => ({ ...m, roomName: room.name })));
    return reply(list.length
      ? `${room.name} markets\n\n` + list.map((m) => card(m)).join("\n\n")
      : `No open markets in ${room.name} yet. Reply "create market in ${room.name}: will ...? 3d" to start one.`);
  };


  // --- Pending clarifying-question state (10 min, per member + chat) ---
  const savePending = async (partial: Partial<PendingIntent>) => {
    if (!senderLink) return;
    const row: PendingIntent = {
      user_id: senderLink.user_id,
      market_id: partial.market_id ?? null,
      code: partial.code ?? null,
      outcome: partial.outcome ?? null,
      amount_naira: partial.amount_naira ?? null,
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    };
    pendingMemory.set(pendingKey, row);
    await admin.from("whatsapp_pending_intents").upsert({ phone: cleanPhone, chat_id: chatKey, ...row, updated_at: new Date().toISOString() });
  };
  const clearPending = async () => {
    pendingMemory.delete(pendingKey);
    await admin.from("whatsapp_pending_intents").delete().eq("phone", cleanPhone).eq("chat_id", chatKey);
  };
  const loadPending = async (): Promise<PendingIntent | null> => {
    let row = pendingMemory.get(pendingKey) ?? null;
    if (!row) {
      const { data } = await admin.from("whatsapp_pending_intents").select("user_id,market_id,code,outcome,amount_naira,expires_at")
        .eq("phone", cleanPhone).eq("chat_id", chatKey).maybeSingle();
      row = (data as PendingIntent | null) ?? null;
      if (row) pendingMemory.set(pendingKey, row);
    }
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now() || (senderLink && row.user_id !== senderLink.user_id)) {
      await clearPending();
      return null;
    }
    return row;
  };
  // Wallet reminder: DM only, once per member per server run, after a
  // successful trade. Never blocks trading; internal balance trades as
  // before whether or not a passkey/payout wallet exists. Never asks
  // for a private key or passkey in WhatsApp.
  const walletReminder = async (userId: string): Promise<string> => {
    if (is_group || walletReminded.has(userId)) return "";
    try {
      const { data } = await admin.from("profiles").select("payout_address, elysium_address").eq("id", userId).maybeSingle();
      if (data?.payout_address || data?.elysium_address) return "";
    } catch { /* pre-SQL: still remind once */ }
    walletReminded.add(userId);
    return "\nOne thing for later. Add your payout wallet for airdrop and leaderboard payouts. Settings, Wallet and airdrop address: https://unipred.site/settings#airdrop Create one with your fingerprint, or paste your own Elysium mainnet address. Your trades here work either way.";
  };
  // One trade path for agent, pending follow-up and !trade: room
  // membership rechecked, balance never shown in group.
  const executeTrade = async (market: MarketRow, outcome: "YES" | "NO", amount: number) => {
    if (market.room_id) {
      const { data: mem } = await admin.from("room_members").select("room_id").eq("room_id", market.room_id).eq("user_id", senderLink!.user_id).maybeSingle();
      if (!mem) return "You are not in that room. Join first with the invite code. !room join CODE";
    }
    const { data, error } = await admin.rpc("place_bet_for", {
      p_user: senderLink!.user_id, p_market: market.id, p_outcome: outcome, p_amount_kobo: Math.round(amount * 100),
    });
    mark("execute_trade");
    if (error) return `That did not go through. ${error.message}`;
    const yesAfter = yesAfterPct(market, outcome, amount);
    const bal = Number((data as { balance_kobo?: number })?.balance_kobo ?? 0) / 100;
    return is_group
      ? `Done. ${outcome} ${formatUsdc(amount)} on #${codeOf(market)}. YES is now ${yesAfter}%.`
      : `Done. ${outcome} ${formatUsdc(amount)} on #${codeOf(market)}. YES is now ${yesAfter}%.\nBalance: ${formatUsdc(bal)}${await walletReminder(senderLink!.user_id)}`;
  };
  // Ask for exactly the missing piece and remember the rest, so the
  // member's next short reply ("Yes", "5000") completes the trade.
  const askMissing = async (pend: Partial<PendingIntent>) => {
    await savePending(pend);
    if (!pend.code && !pend.market_id)
      return reply(`Which market${pend.outcome ? ` for ${pend.outcome}` : ""}${pend.amount_naira ? ` ${formatUsdc(pend.amount_naira)}` : ""}? Reply with the code, like "#WILDAV". Or reply "show markets".`);
    if (!pend.outcome)
      return reply(`Which side for #${pend.code}? YES or NO?${pend.amount_naira ? ` ${formatUsdc(pend.amount_naira)} is ready.` : ""}`);
    return reply(`How much on #${pend.code} ${pend.outcome}? Reply like "5000".`);
  };

  const LINK_GUIDE = "Register free at https://unipred.site. If you already have an account, log in. Then go to Settings, WhatsApp trading. Get your 6 digit code and DM it to me here. Send it like this. link <code>. After that, I can trade for you from the group.";
  const blockedUnlinked = (what: string) => reply(`You can chat with me and view markets and the leaderboard. But ${what} needs a registered, linked UniPred account.\n\n${LINK_GUIDE}`);
  if (bang && !msg) return reply(senderLink ? RULES : `${RULES}\n\n${LINK_GUIDE}`);
  const linkCmd = msg.match(/^(?:link\s+)?<?(\d{6})>?$/i);
  if (linkCmd) {
    const codeHash = createHash("sha256").update(linkCmd[1]).digest("hex");
    const { data: code } = await admin
      .from("whatsapp_link_codes")
      .select("user_id, expires_at, used_at")
      .eq("code_hash", codeHash)
      .maybeSingle();
    if (!code || code.used_at || new Date(code.expires_at).getTime() < Date.now())
      return reply("That code is wrong or expired. Get a fresh one at https://unipred.site. Settings, then WhatsApp trading.");
    await admin.from("whatsapp_link_codes").update({ used_at: new Date().toISOString() }).eq("code_hash", codeHash);
    // One number per account: relinking replaces the old number.
    await admin.from("whatsapp_links").delete().eq("user_id", code.user_id).neq("phone", cleanPhone);
    const { error } = await admin.from("whatsapp_links").upsert({ phone: cleanPhone, user_id: code.user_id });
    if (error) return reply("Linking failed. Get a fresh code in Settings and try again.");
    const { data: prof } = await admin.from("profiles").select("username,is_admin").eq("id", code.user_id).maybeSingle();
    linkCache.set(cleanPhone, { at: Date.now(), userId: code.user_id, isAdmin: Boolean(prof?.is_admin) });
    if (prof?.is_admin)
      return reply(`Linked to @${prof.username}. Welcome, Digital Dealer. I recognise you as the founder and admin of UniPred.\n\n${RULES}`);
    return reply(`Linked to @${prof?.username ?? "your account"}. You are set.\n\n${RULES}`);
  }
  if (/^link\b/i.test(msg))
    return reply(`To link your account, do this. ${LINK_GUIDE}`);

  // !info is for newcomers, so it must answer before the link gate —
  // unlinked group members are exactly who need UniPred explained first.
  if (/^(info|what is unipred\??)$/i.test(msg))
    return reply("UniPred is a prediction market. Digital Dealer founded it. It is built for everyone. You predict YES or NO on university happenings, exams, events and campus community gist. Trade with your balance. Collect when you are right.\n\nHere in WhatsApp, reply \"show markets\". Then reply to a card with \"buy yes $5\". No commands needed. Anyone can chat with me and view markets. Trading needs a registered, linked account." + (senderLink ? siteLine() : `\n\n${LINK_GUIDE}`));


  // Pending follow-up BEFORE greeting/agent: if the bot just asked
  // "Which side for WILDAV — YES or NO?" and the member replies "Yes",
  // that completes the original ₦200,000 trade. It must never reach
  // the greeting (the screenshot bug) or be re-parsed by the agent.
  const followUp = !bang ? parsePendingFollowUp(msg) : null;
  if (followUp && senderLink) {
    const pend = await loadPending();
    if (followUp.cancel) {
      if (pend) { await clearPending(); return reply("Cancelled. No trade placed."); }
    } else if (pend || quotedCode) {
      const merged: Partial<PendingIntent> = {
        market_id: pend?.market_id ?? null,
        code: followUp.code || pend?.code || quotedCode || null,
        outcome: followUp.outcome || pend?.outcome || null,
        amount_naira: followUp.amountNaira || pend?.amount_naira || null,
      };
      const list = await loadList();
      const market = list.find((x) => (merged.market_id && x.id === merged.market_id) || (merged.code && codeOf(x) === merged.code));
      if (merged.code && !market) {
        await clearPending();
        return reply(`No open market #${merged.code} for you. It may have closed. Reply "show markets".`);
      }
      if (market) { merged.market_id = market.id; merged.code = codeOf(market); }
      if (!market || !merged.outcome || !merged.amount_naira) return askMissing(merged);
      await clearPending();
      return reply(await executeTrade(market, merged.outcome, merged.amount_naira));
    } else if (followUp.outcome || followUp.amountNaira) {
      // Bare "yes"/"5000" with nothing pending: ask, never greet/trade.
      return askMissing({ outcome: followUp.outcome ?? null, amount_naira: followUp.amountNaira ?? null, code: followUp.code ?? null });
    }
  }

  // "Make we use that one close trade" after "Oya buy 50000 for yes":
  // finalize the trade just discussed. Merge pending state, the quoted
  // message and recent history. Complete trades execute. Missing
  // pieces are asked for, never guessed. No context at all asks which
  // position, in the member's own register.
  if (!bang && isCloseTradeIntent(msg)) {
    if (!senderLink) return blockedUnlinked("trading");
    const pend = await loadPending();
    const quotedTrade = parseClearTrade(String(quoted_text ?? ""), quotedCode);
    const historyTrade = [...history()].reverse()
      .filter((t) => t.role === "member")
      .map((t) => parseClearTrade(t.text, quotedCode)).find(Boolean) ?? null;
    const merged: Partial<PendingIntent> = {
      market_id: pend?.market_id ?? null,
      code: pend?.code || quotedTrade?.code || historyTrade?.code || quotedCode || null,
      outcome: pend?.outcome || quotedTrade?.outcome || historyTrade?.outcome || null,
      amount_naira: pend?.amount_naira || quotedTrade?.amountNaira || historyTrade?.amountNaira || null,
    };
    if (!merged.code && !merged.outcome && !merged.amount_naira) {
      const pidgin = /\b(make we|wetin|dey|oya|abeg|am)\b/i.test(msg);
      return reply(pidgin
        ? "Which trade you wan close? Reply the market code and side, like \"#WILBIT yes\". If na new trade, reply to the card with \"buy yes $5\"."
        : "Which trade do you want to close? Reply with the market code and side, like \"#WILBIT yes\". For a new trade, reply to the card with \"buy yes $5\".");
    }
    const list = await loadList();
    const market = list.find((x) => (merged.market_id && x.id === merged.market_id) || (merged.code && codeOf(x) === merged.code));
    if (merged.code && !market) {
      await clearPending();
      return reply(`No open market #${merged.code} for you. It may have closed. Reply "show markets".`);
    }
    if (market) { merged.market_id = market.id; merged.code = codeOf(market); }
    if (!market || !merged.outcome || !merged.amount_naira) return askMissing(merged);
    await clearPending();
    return reply(await executeTrade(market, merged.outcome, merged.amount_naira));
  }
  // Small talk ("Are you stressed?") answered plainly, no model call.
  // It used to fall to the agent and return the generic fallback.
  if (!bang) {
    const small = deterministicSmallTalk(msg);
    if (small) { remember(msg, small); return reply(small); }
  }

  // Greetings/smalltalk: a tagged or reply "hi" is addressed to the bot, so
  // it must answer — the agent used to classify it casual ("none") and the
  // group path stayed silent, and unlinked members never reached the agent.
  // Deterministic (no model call, no credits). Untagged casual chat never
  // reaches this route at all (bot/bot.mjs), so group silence is preserved.
  if (/\b(tag|mention|ping|call)\b[^.]{0,30}\b(everyone|everybody|all|folks|people|members)\b/i.test(msg) || /\b(everyone|everybody)\b[^.]{0,20}\b(tag|mention|ping)\b/i.test(msg))
    return reply("I cannot tag everyone. Only group admins can mention all. Want me to show open markets instead?");
  // Money transfer requests get a plain no at once, no model call.
  // Balances are for trading only. The bot never sends money to anyone.
  if (/\b(send|transfer|give|pay)\b[^.]{0,60}\b(money|balance|him|her|them|me)\b/i.test(msg) || /\bfrom my balance\b/i.test(msg))
    return reply("No. I cannot send money from your balance to anyone. Your balance is for trading on UniPred only.");
  // Date and election questions, answered deterministically with the
  // Lagos date and INEC revised timetable. The model used to claim it
  // had neither date. Verified 2026-12-24 against INEC reporting.
  if (/\b(how many days|days? (to|until|before)|when is|date of)\b[^.]{0,40}\b(general election|presidential election|election)\b/i.test(msg) || /\bgeneral election\b[^.]{0,30}\b(when|date|days)\b/i.test(msg)) {
    const lagos = new Date(new Date().toLocaleString("en-US", { timeZone: "Africa/Lagos" }));
    const days = Math.max(0, Math.round((Date.UTC(2027, 0, 16) - Date.UTC(lagos.getFullYear(), lagos.getMonth(), lagos.getDate())) / 86400000));
    return reply(`Presidential and National Assembly elections hold Saturday 16 January 2027. That is ${days} days from today. Governorship and State Assembly elections follow Saturday 6 February 2027.`);
  }
  if (/\b(what is today|today'?s date|what date is it|current date)\b/i.test(msg)) {
    const today = new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Lagos", weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(new Date());
    return reply(`Today is ${today}, Lagos time.`);
  }
  // Explicit link ask always gets the page, repeat guard or not.
  if (/\b(send|share|drop|give|show)\b[^.]{0,25}\b(link|site|website|page|url)\b/i.test(msg)
      || /\b(what|where)\b[^.]{0,30}\b(link|website|site|page)\b/i.test(msg)
      || /\bunipred (link|site|website|page)\b/i.test(msg)
      || /\bwhere (do i|can i) (register|sign ?up|join)\b/i.test(msg)) {
    lastSiteLinkAt.set(chatKey, Date.now());
    const text = senderLink
      ? `Here: ${SITE_LINK}. Markets, leaderboard and your account live there.`
      : `Here: ${SITE_LINK}. Register free there, then link your WhatsApp in Settings so you can trade from the group.`;
    remember(msg, text);
    return reply(text);
  }
  // Founder/admin identity, answered deterministically. Anyone may
  // ask. Only the verified linked admin account is recognised as
  // Digital Dealer. Claims from anyone else get corrected plainly.
  if (!bang) {
    const founderText = founderReply(msg, isFounder ? "founder" : senderLink ? "linked" : "unlinked");
    if (founderText) { remember(msg, founderText); return reply(founderText); }
  }
  if (/\b(wallet address|payout address|airdrop address|add (my )?address|where.*(add|put|save).*(address|wallet))\b/i.test(msg)) {
    const text = "Add your payout address here: https://unipred.site/settings#airdrop\nOpen Settings, Wallet and airdrop address. Create a wallet with your fingerprint, or paste your own Elysium mainnet address. That is where real USDC or HYPE payouts will go.";
    remember(msg, text);
    return reply(text);
  }
  // UNP points. General explanation for everyone in group. Personal
  // breakdown is private, DM only, same rule as balance.
  if (/\bunp\b|\bairdrop points?\b|\bmy points\b/i.test(msg)) {
    const personal = /\b(my|how many|how much|wetin be my|show me my)\b/i.test(msg);
    if (!personal) {
      const text = "UNP is how your testnet record counts. Profit counts most: 1 UNP per \u20a61 profit, plus 1,000 per resolved market you traded. Bonuses alone earn zero. UNP is not money. It decides your share of the first sponsor pool. Full page: https://unipred.site/unp";
      remember(msg, text);
      return reply(text);
    }
    if (is_group) return reply("DM me \"my UNP\". Your points breakdown stays private, so I will not show it here.");
    if (!senderLink) return reply(`Your UNP needs a registered, linked account first.\n\n${LINK_GUIDE}`);
    const { data, error } = await admin.rpc("unp_points_for_user", { p_user: senderLink.user_id });
    if (error || !data) return reply("UNP points are being set up. Check https://unipred.site/unp in a bit. Your profit and resolved markets are already being counted.");
    const u = data as { status: string; total_unp: number; share_pct: number; profit_unp: number; activity_unp: number; balance_unp: number; resolved_markets: number; snapshot_at: string | null };
    const text = `${u.status === "final" ? "Final" : "Estimated"} UNP: ${Math.round(Number(u.total_unp)).toLocaleString()} UNP. That is ${Number(u.share_pct).toFixed(2)}% of all UNP.\nProfit: ${Math.round(Number(u.profit_unp)).toLocaleString()} UNP. Activity: ${Math.round(Number(u.activity_unp)).toLocaleString()} UNP from ${u.resolved_markets} resolved markets. Earned balance: ${Math.round(Number(u.balance_unp)).toLocaleString()} UNP.\n${u.snapshot_at ? "Snapshot date is set. " : "Snapshot date is not set yet. "}Details: https://unipred.site/unp`;
    remember(msg, text);
    return reply(text);
  }
  // Function, not a constant: siteLine() marks the link sent, so it
  // must only run when the greeting is actually returned.
  const GREETING = () => (isFounder ? "Digital Dealer. UniPred here." : "UniPred here.")
    + " We predict YES or NO on university happenings, exams, events and campus community gist. Built for everyone, not just students.\n\nWanna trade? Reply or tag me.\n\"show markets\"\nReply to a card: \"buy yes $5\"\n\"who is winning?\""
    + (senderLink ? siteLine() : `\n\nAnyone can chat and view markets with me. To trade, register and link once. ${LINK_GUIDE}`);
  if (/^(hi+|hello+|hey+|yo|sup|hiya|how far|good (morning|afternoon|evening)|thanks|thank you|who are you|what can you do)(\s+there)?[!. ]*$/i.test(msg))
    return reply(GREETING());
  // Common small talk, answered without a model call. Fast and free.
  if (/^(how are you( doing)?|how is it going|how body|you good|are you (ok|okay|there|awake))[?!. ]*$/i.test(msg))
    return reply("I am good. Markets are open. Reply \"show markets\" and pick your side.");
  if (/^(ok(ay)?|alright|nice|good|great|lol+|haha+|no wahala|sharp|correct)[!. ]*$/i.test(msg))
    return reply("Correct. Reply \"show markets\" when you are ready to trade.");

  const link = senderLink;
  if (!link) {
    // Everyone may converse and view (info/markets/leaderboard/help);
    // only a registered + linked account may trade, create markets,
    // use rooms or see a balance. Registered-but-unlinked is the same
    // state from here — the phone is not tied to any account yet — so
    // guidance covers both signup and linking. Untagged casual group
    // chat never reaches this route (bot/bot.mjs), so silence there
    // is preserved; anything addressed to the bot gets an answer.
    const publicMarkets = async () => {
      const now = Date.now();
      if (now - (lastMarketsAt.get(cleanPhone) || 0) < 5000) return silent();
      lastMarketsAt.set(cleanPhone, now);
      const list = await loadList(); // main markets only: no link, no rooms
      return reply(list.length
        ? "Open markets\n\n" + list.map((m) => card(m)).join("\n\n") + `\n\nViewing is free for everyone. To trade, you need an account. ${LINK_GUIDE}`
        : "No open markets right now. Ask me again soon. We can chat meanwhile.");
    };
    const publicLeaderboard = async () => {
      const rows = await weeklyLeaderboard();
      return reply(rows.length
        ? "Leaderboard this week\n" + rows.map((r) => `${r.rank}. @${r.username} · +${formatUsdc(Number(r.profit_kobo) / 100)}`).join("\n")
        : "Leaderboard this week\nNo profits yet. Reply \"show markets\" to see what is open.");
    };
    // A short trade answer to a quoted card/question ("yes", "5000")
    // is a trade attempt, not conversation — block it with guidance
    // instead of letting the agent chat around it.
    if (followUp && (quotedCode || (followUp.outcome && followUp.amountNaira)))
      return blockedUnlinked("trading");
    if (parseClearTrade(msg, quotedCode)) return blockedUnlinked("trading");
    const canonical = deterministicWhatsAppIntent(msg) ?? msg;
    const marketsView = canonical.match(/^(?:markets|list)(?:\s+(?:in\s+)?(.+))?$/i);
    if (marketsView) {
      if (marketsView[1]?.trim())
        return blockedUnlinked("viewing room markets (they're members-only)");
      return publicMarkets();
    }
    const lbView = canonical.match(/^leaderboard(?:\s+#?(.+))?$/i);
    if (lbView) {
      if (lbView[1]?.trim())
        return blockedUnlinked("viewing a room leaderboard (it's members-only)");
      return publicLeaderboard();
    }
    if (/^help$/i.test(canonical)) return reply(`${RULES}\n\n${LINK_GUIDE}`);
    if (/^balance$/i.test(canonical)) return blockedUnlinked("checking a balance");
    if (/^rooms$/i.test(canonical)) return blockedUnlinked("using rooms");
    if (/^(?:room (?:create|join)|create room|join room)\b/i.test(canonical))
      return blockedUnlinked("creating or joining rooms");
    if (/^(?:market|create market)\b/i.test(canonical))
      return blockedUnlinked("creating markets");
    if (/^trade\b/i.test(canonical) || (bang && /^(?:yes|no)\s+\d/i.test(canonical)))
      return blockedUnlinked("trading");
    if (bang) return reply(`${RULES}\n\n${LINK_GUIDE}`);
    try {
      const list = await loadList();
      const smart = smartReply(list);
      if (smart) { const text = smart + siteLine(); remember(msg, text); return reply(text); }
      const intent = await parseWhatsAppAgent(msg, agentMarkets(list), quotedCode,
        { history: history(), groupHistory: groupHistory(), news: await freshNews(msg), quotedText: String(quoted_text ?? ""), linked: false, founder: false, siteLinkRecent: siteLinkRecent() });
      mark("agent_unlinked");
      // The model only parses; every gate below is deterministic.
      if (intent.action === "markets")
        return intent.room ? blockedUnlinked("viewing room markets (they're members-only)") : publicMarkets();
      if (intent.action === "leaderboard")
        return intent.room ? blockedUnlinked("viewing a room leaderboard (it's members-only)") : publicLeaderboard();
      if (intent.action === "trade") return blockedUnlinked("trading");
      if (intent.action === "create_market") return blockedUnlinked("creating markets");
      if (intent.action === "balance") return blockedUnlinked("checking a balance");
      if (intent.action === "rooms") return blockedUnlinked("using rooms");
      if (intent.action === "help") return reply(`${RULES}\n\n${LINK_GUIDE}`);
      if ((intent.action === "chat" || intent.action === "ask" || intent.action === "info") && intent.reply) {
        // Never let a model reply invent a balance for an unlinked member.
        if (/balance[^.]{0,40}₦\s?[\d,]+/i.test(intent.reply)) return blockedUnlinked("checking a balance");
        const text = guardSiteLink(intent.reply);
        remember(msg, text);
        return reply(text);
      }
    } catch { /* converse fallback below */ }
    return reply(/\?$/.test(msg) ? "Good question. I am slow just now. Ask me again, or reply \"show markets\" and we start from there. Trading needs a registered, linked account." : "I hear you. Reply \"show markets\" or \"who is winning?\" to look around. Trading needs a registered, linked account.");
  }

  // Agent: tagged plain talk in a group trades directly when clear
  // (member's call, 2026-12-21: no confirm step). The model only parses;
  // every guard below is deterministic — linked member (checked above),
  // market must be in the sender's own list (main + rooms they belong to,
  // so room trades stay members-only), amount must literally appear in
  // their message, and low confidence asks instead of guessing with money.
  // Clear plain-talk intents are rewritten deterministically before the
  // agent sees them: "show me my rooms" must list rooms (the agent once
  // answered it with "Which market and how much?"), "show me kingsmen
  // room markets" must show that room only, and "create market in
  // kingsmen room: ..." must resolve the room named "kingsmen".
  // See lib/whatsappParse.ts for the covered shapes + parser tests.
  const deterministic = deterministicWhatsAppIntent(msg);
  if (deterministic) msg = deterministic;

  // Clear trades and common market questions skip the model. The model
  // call is the slowest part of a group reply, often several seconds.
  if (!bang) {
    const clear = parseClearTrade(msg, quotedCode);
    if (clear) {
      if (!clear.code) return askMissing({ outcome: clear.outcome, amount_naira: clear.amountNaira });
      const list = await loadList();
      const market = list.find((x) => codeOf(x) === clear.code);
      if (!market) return reply(`No open market #${clear.code} for you. It may have closed. Reply "show markets".`);
      return reply(await executeTrade(market, clear.outcome, clear.amountNaira));
    }
    if (/^(how does (this|it|unipred) work|how do i (trade|play|start))\??$/i.test(msg))
      return reply("Pick a market. Reply to its card with \"buy yes $5\" or \"buy no $5\". YES pays if it happens. NO pays if it does not. Reply \"show markets\" to start.");
    {
      const list = await loadList();
      const smart = smartReply(list);
      if (smart) { const text = smart + siteLine(); remember(msg, text); return reply(text); }
    }
    const opinion = msg.match(/^(?:what do you think(?: about)?|your (?:take|view)(?: on)?|price of|how much is)\s+(?:the\s+)?#?([a-z0-9]{2,10})\s*(?:market)?\??$/i)
      || (quotedCode && /^(what do you think|your (take|view)|price\??|odds\??)$/i.test(msg) ? [msg, quotedCode] : null);
    if (opinion) {
      const list = await loadList();
      const market = list.find((x) => codeOf(x) === opinion[1].toUpperCase());
      if (market) {
        const yes = yesPct(market);
        const read = yes >= 65 ? "Most people here think it happens." : yes <= 35 ? "Most people here doubt it." : "The group is split on it.";
        return reply(`#${codeOf(market)} YES is at ${yes}%. ${read} You buying, or just watching?` + siteLine());
      }
    }
  }

  if (!bang && !/^(markets(\s+.*)?|list|help|balance|rooms|info|leaderboard(\s+.*)?|room (create|join)\s+.*|create room\s+.*|join room\s+.*|market\s+.*|create market\s+.*|trade\s+.*)$/i.test(msg)) {
    const list = await loadList();
    let intent;
    try {
      intent = await parseWhatsAppAgent(msg, agentMarkets(list), quotedCode,
        { history: history(), groupHistory: groupHistory(), news: await freshNews(msg), quotedText: String(quoted_text ?? ""), linked: true, founder: isFounder, siteLinkRecent: siteLinkRecent() });
      mark("agent_linked");
    } catch {
      return reply("I am slow right now. Reply to a market card with \"buy yes $5\". Or use the backup. !trade yes CODE $5");
    }
    // Tagged/reply smalltalk the agent calls "none" still gets a friendly
    // answer with examples — silence only for untagged casual chat, which
    // never reaches this route.
    if (intent.action === "chat") { const text = guardSiteLink(intent.reply || "I hear you. Reply \"show markets\" to see open markets, or name the side you are eyeing."); remember(msg, text); return reply(text); }
    if (intent.action === "none") return reply(GREETING());
    if (intent.action === "ask" || intent.confidence < 0.5) {
      // Remember the partial trade so "Yes"/"5000" next completes it.
      const writtenAmt = writtenAmountsNaira(msg);
      const pendCode = intent.code || quotedCode || null;
      const pendMarket = pendCode ? list.find((x) => codeOf(x) === pendCode) : undefined;
      if (pendCode || intent.outcome || intent.amountNaira || writtenAmt.length)
        await savePending({ market_id: pendMarket?.id ?? null, code: pendCode, outcome: intent.outcome || null, amount_naira: intent.amountNaira || writtenAmt[writtenAmt.length - 1] || null });
      remember(msg, intent.reply || "Which market and how much?");
      return reply(intent.reply || "Which market, and how much? Reply to a card with \"buy yes $5\". Or reply \"show markets\".");
    }
    if (intent.action !== "trade") {
      // Translate plain talk into the canonical command and fall through to
      // the deterministic handlers below — one code path, same guards.
      if (intent.action === "create_market") {
        if (intent.question.length < 10) return reply("Give me the full question. Like this. \"create market: will our department win Friday? 3d\"");
        const mins = Math.min(10080, Math.max(30, intent.minutes || 1440));
        msg = `market ${intent.room ? `in ${normalizeRoomName(intent.room)} : ` : ""}${intent.question} ${mins}m`;
      } else if (intent.action === "leaderboard") msg = `leaderboard${intent.room ? " " + normalizeRoomName(intent.room) : ""}`;
      else if (intent.action === "markets") msg = `markets${intent.room ? " " + normalizeRoomName(intent.room) : ""}`;
      else msg = intent.action; // balance | rooms | info | help
    } else {
    const market = list.find((x) => codeOf(x) === (intent.code || quotedCode));
    // Amount must be written by the member: 2000, 2k, $50 or 50 usdc.
    const written = writtenAmountsNaira(msg);
    if (!market || !intent.outcome || intent.confidence < 0.8 || !written.includes(intent.amountNaira) || intent.amountNaira < 1) {
      await savePending({ market_id: market?.id ?? null, code: market ? codeOf(market) : (intent.code || quotedCode || null), outcome: intent.outcome || null, amount_naira: written.includes(intent.amountNaira) ? intent.amountNaira : (written[written.length - 1] ?? null) });
      return reply(`I did not read that right. No trade placed. Reply ${!intent.outcome ? '"yes" or "no"' : !written.length ? 'the amount, like "5000"' : 'to the market card with "buy yes $5"'} and I will complete it.`);
    }
    return reply(await executeTrade(market, intent.outcome, intent.amountNaira));
    }
  }

  if (/^help$/i.test(msg)) return reply(RULES);
  const marketsCmd = msg.match(/^(?:markets|list)(?:\s+(?:in\s+)?(.+))?$/i);
  if (marketsCmd) {
    const now = Date.now();
    if (now - (lastMarketsAt.get(cleanPhone) || 0) < 5000) return silent();
    lastMarketsAt.set(cleanPhone, now);
    if (marketsCmd[1]?.trim()) return roomMarketsReply(marketsCmd[1].trim());
    const list = await loadList();
    return reply(list.length ? "Open markets\n\n" + list.map((m) => card(m)).join("\n\n") + siteLine() : "No open markets right now. Reply \"create market: will ...? 3d\" to start one." + siteLine());
  }
  if (/^info$/i.test(msg)) return reply("UniPred is a prediction market built for everyone. Predict YES or NO on university happenings, exams, events and campus community gist. Trade with your balance. Collect when you are right. Reply \"show markets\" to start.");


  const createRoom = msg.match(/^(?:room create|create room)\s+(.{3,50})$/i);
  if (createRoom) {
    const { data, error } = await admin.rpc("create_room_for", { p_user: link.user_id, p_name: createRoom[1].trim() });
    if (error) return reply(`That did not go through. ${error.message}`);
    const r = data as { id?: string; invite_code?: string };
    return reply(`Room "${createRoom[1].trim()}" created.\nInvite code: ${r.invite_code ?? ""}. Members join with !room join ${r.invite_code ?? ""}.\nReply \"create market: will ...? 3d\" to start one.`);
  }
  const joinRoom = msg.match(/^(?:room join|join room)\s+([a-z0-9]{4,12})$/i);
  if (joinRoom) {
    const { error } = await admin.rpc("join_room_for", { p_user: link.user_id, p_code: joinRoom[1].toUpperCase() });
    if (error) return reply(`That did not go through. ${error.message}`);
    return reply("You are in. Reply \"my rooms\" to see your rooms.");
  }
  if (/^rooms$/i.test(msg)) {
    const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", link.user_id).limit(10);
    const ids = (mem ?? []).map((r) => r.room_id);
    if (!ids.length) return reply("No rooms yet. Create one with !room create Hostel League.");
    const { data: rms } = await admin.from("rooms").select("name,invite_code").in("id", ids);
    return reply((rms ?? []).map((r) => `${r.name}. Code #${r.invite_code}`).join("\n"));
  }
  const createMarket = msg.match(/^(?:market|create market)(?:\s+in\s+(.+?)\s*:)?\s*(.{10,160})$/i);
  if (createMarket) {
    let room: { id: string; name: string } | null = null;
    if (createMarket[1]) {
      // Members-only fuzzy resolution: "kingsmen room" finds the room
      // named "kingsmen"; a room the sender is not in is never used.
      const resolved = await resolveRoom(createMarket[1]);
      if (!resolved.room) return reply(resolved.error!);
      room = resolved.room;
    } else {
      const { data: mem } = await admin.from("room_members").select("room_id").eq("user_id", link.user_id).order("joined_at", { ascending: false }).limit(1);
      if (mem?.length) {
        const { data: r } = await admin.from("rooms").select("id,name").eq("id", mem[0].room_id).maybeSingle();
        room = r;
      }
      if (!room) return reply("Create a room first. !room create Kingsmen");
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
    if (error) return reply(`That did not go through. ${error.message}`);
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
    return reply(card({ id: marketId ?? "", question: q, stake_yes_kobo: 0, stake_no_kobo: 0, closes_at: closes, room_id: room.id, code, traders: 0, engine: "amm", pool_yes: 0, pool_no: 0, volume_kobo: 0, roomName: room.name } as MarketRow));
  }

  const lb = msg.match(/^leaderboard(?:\s+#?(.+))?$/i);
  if (lb) {
    let room: { id: string; name: string; invite_code: string } | null = null;
    if (lb[1]) {
      const resolved = await resolveRoom(lb[1]);
      if (!resolved.room) return reply(resolved.error!);
      room = resolved.room;
    }
    if (!room) {
      const rows = await weeklyLeaderboard();
      return reply(rows.length
        ? "Leaderboard this week\n" + rows.map((r) => `${r.rank}. @${r.username} · +${formatUsdc(Number(r.profit_kobo) / 100)}`).join("\n")
        : "Leaderboard this week\nNo profits yet. Reply \"show markets\" to trade.");
    }
    const { data: roomMarkets } = await admin.from("markets").select("id").eq("room_id", room.id).eq("status", "resolved");
    const mIds = (roomMarkets ?? []).map((m) => m.id);
    if (!mIds.length) return reply(`No resolved markets in ${room.name} yet.`);
    const { data: ledger } = await admin.from("ledger").select("user_id,amount_kobo").in("market_id", mIds)
      .in("kind", ["trade_buy", "trade_sell", "payout", "refund"]);
    const profit = new Map<string, number>();
    for (const l of ledger ?? []) profit.set(l.user_id, (profit.get(l.user_id) ?? 0) + Number(l.amount_kobo));
    const ranked = [...profit.entries()].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 10);
    if (!ranked.length) return reply(`No profits in ${room.name} yet.`);
    const { data: profs } = await admin.from("profiles").select("id,username").in("id", ranked.map(([id]) => id));
    const name = new Map((profs ?? []).map((x) => [x.id, x.username]));
    return reply(`${room.name} leaderboard\n` + ranked.map(([id, v], i) => `${i + 1}. @${name.get(id) ?? "member"} +${formatUsdc(v / 100)}`).join("\n"));
  }

  if (/^balance$/i.test(msg)) {
    if (is_group) return reply("DM me \"balance\". Balances stay private, so I will not show yours here.");
    const [{ data: p }, { data: w }] = await Promise.all([
      admin.from("profiles").select("username").eq("id", link.user_id).maybeSingle(),
      admin.from("wallets").select("balance_kobo").eq("user_id", link.user_id).maybeSingle(),
    ]);
    return reply(p ? `@${p.username} balance: $${(Number(w?.balance_kobo ?? 0) / 100 / 1398.16).toFixed(2)} testnet USDC (₦${(Number(w?.balance_kobo ?? 0) / 100).toLocaleString()}). Testnet only, no real value yet.` : "I cannot find that account.");
  }

  if (/^trade\b/i.test(msg) && !/^trade\s+(yes|no)\s+#?[a-z0-9]{2,10}\s+\d[\d,]*$/i.test(normalizeUsdcAmounts(msg)))
    return reply("Reply to the market card with \"buy yes 4000\". Backup is !trade yes HOF26 4000.");
  const tradeCmd = normalizeUsdcAmounts(msg).match(/^trade\s+(yes|no)\s+#?([a-z0-9]{2,10})\s+(\d[\d,]*)$/i);
  // A malformed !trade must error, never fall through to the loose parser:
  // "!trade yes HOF26" (no amount) used to read 26 as the amount and trade
  // the first open market. Loose form now also requires an explicit market.
  if (/^trade\b/i.test(msg) && !tradeCmd) return reply("Reply to the market card with \"buy yes 4000\". Or reply \"show markets\".");
  const m = tradeCmd || (bang ? msg.match(/^(yes|no)\s+(\d[\d,]*)\s+on\s+#?([a-z0-9]{2,10}|\d+)$/i) : null);
  if (!m) return is_group && !bang ? silent() : reply(RULES);
  const outcome = m[1].toUpperCase();
  const amount = Number((tradeCmd ? m[3] : m[2]).replace(/,/g, ""));
  const ref = tradeCmd ? m[2] : m[3];
  const list = await loadList();
  const market = ref && /^\d+$/.test(ref) ? list[Number(ref) - 1] : ref ? list.find((x) => codeOf(x) === ref.toUpperCase()) : list[0];
  if (!market) return reply(`No open market ${ref ? "#" + ref.toUpperCase() : ""} for you. Reply \"show markets\". Room markets need membership. Join with !room join CODE.`);
  if (!amount || amount < 1) return reply("That amount is too small. Reply to the card with \"buy yes 4000\".");
  if (market.room_id) {
    const { data: mem } = await admin.from("room_members").select("room_id").eq("room_id", market.room_id).eq("user_id", link.user_id).maybeSingle();
    if (!mem) return reply("You are not in that room. Join first. !room join CODE");
  }

  const { data, error } = await admin.rpc("place_bet_for", {
    p_user: link.user_id, p_market: market.id, p_outcome: outcome, p_amount_kobo: Math.round(amount * 100),
  });
  if (error) return reply(`That did not go through. ${error.message}`);
  const bal = Number((data as { balance_kobo?: number })?.balance_kobo ?? 0) / 100;
  const yesAfter = yesAfterPct(market, outcome, amount);
  return reply(is_group
    ? `Done. ${outcome} ${formatUsdc(amount)} on #${codeOf(market)}. YES is now ${yesAfter}%.`
    : `Done. ${outcome} ${formatUsdc(amount)} on #${codeOf(market)}. YES is now ${yesAfter}%.\nBalance: ${formatUsdc(bal)}${await walletReminder(link.user_id)}`);
}
