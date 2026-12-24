// Deterministic plain-talk parsing for the WhatsApp bot.
//
// Members say "create market in kingsmen room: ..." and "show me my
// rooms". The room is named "kingsmen" — the trailing word "room" is
// just how people talk — and a rooms request must never reach the AI
// agent, which once answered it with "Which market and how much?".
// These helpers rewrite clear intents into the canonical commands the
// route handlers already understand, before any model call.

// Balances migrated to testnet USDC display (2026-12-24). Internal
// amounts stay naira/kobo; $ / USDC amounts convert at this rate,
// matching lib/usdc.ts DEFAULT_NGN_PER_USD.
export const NGN_PER_USD = 1398.16;
export const usdcToNaira = (usd: number) => Math.round(usd * NGN_PER_USD);
export const formatUsdc = (naira: number) => `$${(naira / NGN_PER_USD).toFixed(2)} testnet USDC`;

/** "$50" / "50 usdc" / "50 dollars" -> naira equivalent token, so
 *  every existing amount shape understands USDC trades. Plain
 *  numbers stay naira ("5000" = ₦5,000 = $3.58). */
export function normalizeUsdcAmounts(raw: string): string {
  const conv = (_m: string, n: string, k?: string) =>
    String(usdcToNaira(Number(n.replace(/,/g, "")) * (k ? 1000 : 1))) + " ";
  return raw
    .replace(/\$\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/gi, conv)
    .replace(/(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:usdc|usd|dollars?|\$)\b/gi, conv);
}

/** Every amount the member literally wrote, in naira. USDC amounts
 *  count at their converted naira value. */
export function writtenAmountsNaira(raw: string): number[] {
  return [...normalizeUsdcAmounts(raw).matchAll(/(?<![a-z0-9])(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/gi)]
    .map((x) => Math.round(Number(x[1].replace(/,/g, "")) * (x[2] ? 1000 : 1)))
    .filter((n) => n >= 1);
}

const ROOM_SUFFIX = /\s+(room|group|chat)$/i;

/** "Kingsmen Room" / "the kingsmen group" / "#kingsmen" -> "kingsmen". */
export function normalizeRoomName(raw: string): string {
  let s = String(raw ?? "")
    .trim()
    .replace(/^#/, "")
    .replace(/[.!?]+$/, "")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/^(the|my)\s+/i, "");
  // Strip trailing room/group/chat repeatedly ("kingsmen room chat"),
  // but never strip the only word ("Room" alone stays "Room").
  while (ROOM_SUFFIX.test(s) && s.replace(ROOM_SUFFIX, "").trim()) {
    s = s.replace(ROOM_SUFFIX, "").trim();
  }
  return s;
}

const normKey = (s: string) =>
  normalizeRoomName(s).toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

export interface RoomLike {
  name: string;
  invite_code: string;
}

export type RoomMatch<T extends RoomLike> =
  | { room: T; error?: undefined }
  | { room?: undefined; error: string };

/**
 * Resolve a wanted room among the sender's own rooms: invite code,
 * exact name ignoring a trailing "room/group/chat", then a unique
 * fuzzy match (prefix or contained). Duplicates ask for the code
 * instead of guessing. Members-only is the caller's job: pass only
 * rooms the sender belongs to.
 */
export function matchRoom<T extends RoomLike>(rooms: T[], wantedRaw: string): RoomMatch<T> {
  const wanted = normalizeRoomName(wantedRaw);
  const key = normKey(wantedRaw);
  if (!key) return { error: `Reply "my rooms" to see your rooms.` };

  const byCode = rooms.find((r) => r.invite_code.toUpperCase() === wanted.toUpperCase());
  if (byCode) return { room: byCode };

  const exact = rooms.filter((r) => normKey(r.name) === key);
  if (exact.length === 1) return { room: exact[0] };
  if (exact.length > 1)
    return {
      error:
        `Two rooms are named ${wanted}. Use the code.\n` +
        exact.map((r) => `"show #${r.invite_code} markets"`).join("\n"),
    };

  const fuzzy = rooms.filter((r) => {
    const name = normKey(r.name);
    return name.startsWith(key) || key.startsWith(name) || name.includes(key) || key.includes(name);
  });
  if (fuzzy.length === 1) return { room: fuzzy[0] };
  if (fuzzy.length > 1)
    return {
      error:
        `Which room did you mean?\n` +
        fuzzy.map((r) => `${r.name}. Code #${r.invite_code}`).join("\n") +
        `\nReply with the code, like "show #${fuzzy[0].invite_code} markets".`,
    };

  return { error: `No room "${wanted}" among yours. Reply "my rooms" to see them.` };
}

/**
 * Rewrite a clear plain-talk intent into its canonical command, or
 * return null to let the AI agent parse it. Only unambiguous shapes
 * match here — anything trade-like still goes through the agent and
 * its deterministic money guards.
 */
export function deterministicWhatsAppIntent(raw: string): string | null {
  const msg = raw.trim().replace(/\s+/g, " ");
  const clean = (s: string) => s.replace(/[.!?]+$/, "").trim();

  // "show me my rooms" / "my rooms" / "what rooms am I in?"
  if (
    /^(?:show|list|see|open)?\s*(?:me\s+)?(?:my\s+)?rooms?[.!?]*$/i.test(msg) ||
    /^what rooms (?:am i in|do i have|have i joined)[.!?]*$/i.test(msg) ||
    /^which rooms (?:am i in|do i have)[.!?]*$/i.test(msg)
  )
    return "rooms";

  // "show my balance" / "what is my balance?"
  if (/^(?:show|check|see)?\s*(?:me\s+)?(?:my\s+)?balance[.!?]*$/i.test(msg) ||
      /^what(?:'s| is) my balance[.!?]*$/i.test(msg))
    return "balance";

  // "create market in kingsmen room: Will ...? 3d"
  // "create a market in the kingsmen group - Will ...?"
  // "in kingsmen room create market: Will ...?"
  let m =
    msg.match(/^create\s+(?:a\s+)?market\s+in\s+(.+?)\s*[:\-–]\s*(.{10,160})$/i) ||
    msg.match(/^in\s+(.+?)\s+create\s+(?:a\s+)?market\s*[:\-–]?\s*(.{10,160})$/i);
  if (m) return `market in ${normalizeRoomName(m[1])} : ${m[2].trim()}`;

  // "create market in kingsmen room will Davexinoh make $50,000?"
  // (no separator — the question starts at will/is/does/can/...)
  m = msg.match(
    /^create\s+(?:a\s+)?market\s+in\s+(.+?)\s+((?:will|is|does|do|can|has|have|did)\b.{9,160})$/i,
  );
  if (m) return `market in ${normalizeRoomName(m[1])} : ${m[2].trim()}`;

  // "show me kingsmen room markets" / "markets in kingsmen group" /
  // "kingsmen markets" — but not "show markets" / "open markets".
  m =
    msg.match(/^(?:show|list|see|open)\s+(?:me\s+)?(?:the\s+)?(.+?)\s+markets?[.!?]*$/i) ||
    msg.match(/^(?:(?:show|list|see|open)\s+(?:me\s+)?)?markets?\s+(?:in|for)\s+(.+?)[.!?]*$/i) ||
    msg.match(/^([a-z0-9#][a-z0-9# ]{1,40}?)\s+markets?[.!?]*$/i);
  if (m) {
    const room = normalizeRoomName(clean(m[1]));
    if (/^(create|trade|buy|sell|new)$/i.test(room)) return null;
    if (/^(open|all|main|general|the|show|list|a|an|my|me|show me|list me|see me)$/i.test(room))
      return "markets";
    return `markets ${room}`;
  }
  if (/^(?:show|list|see|open)\s+(?:me\s+)?(?:the\s+)?(?:open\s+)?markets?[.!?]*$/i.test(msg))
    return "markets";

  // "who is winning in kingsmen room?" / "leaderboard kingsmen group"
  m =
    msg.match(/^who(?:'s| is) winning(?:\s+in\s+(.+?))?[.!?]*$/i) ||
    msg.match(/^leaderboard(?:\s+(?:in\s+)?(.+?))?[.!?]*$/i);
  if (m) return m[1] ? `leaderboard ${normalizeRoomName(clean(m[1]))}` : "leaderboard";

  return null;
}

// --- Pending clarifying-question follow-ups ---------------------------
// When the bot asks "Which side for WILDAV — YES or NO?", the member
// answers "Yes". That bare answer must complete the original trade,
// never fall through to the greeting/agent. These helpers recognise
// only unambiguous follow-up shapes; everything else returns null.
export interface PendingFollowUp {
  outcome?: "YES" | "NO";
  amountNaira?: number;
  code?: string;
  cancel?: boolean;
}

export function parsePendingFollowUp(raw: string): PendingFollowUp | null {
  const msg = normalizeUsdcAmounts(raw).trim().replace(/\s+/g, " ");
  if (/^(cancel|stop|forget it|never ?mind|leave it)[.! ]*$/i.test(msg)) return { cancel: true };
  const code = msg.match(/#([a-z0-9]{2,10})\b/i)?.[1]?.toUpperCase();
  const side = msg.match(/^(yes|yeah|yep|y|no|nah|nope|n)\b/i)?.[1]?.toLowerCase();
  const outcome = side ? (/^(y|yes|yeah|yep)$/.test(side) ? "YES" as const : "NO" as const) : undefined;
  const amt = msg.match(/(?:₦|ngn\s*)?(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i);
  const amountNaira = amt ? Math.round(Number(amt[1].replace(/,/g, "")) * (amt[2] ? 1000 : 1)) : undefined;
  // Only shapes that are clearly an answer: side alone, amount alone,
  // side+amount, or any of those with a market code. A sentence that
  // merely contains yes/a number is plain talk for the agent.
  const rest = msg
    .replace(/^(yes|yeah|yep|y|no|nah|nope|n)\b/i, "")
    .replace(/#[a-z0-9]{2,10}\b/i, "")
    .replace(/(?:₦|ngn\s*)?\d[\d,]*(?:\.\d+)?\s*k?\b/i, "")
    .replace(/\b(on|for|please|pls|with|put|buy|trade)\b/gi, "")
    .replace(/[.!?,]/g, "")
    .trim();
  if (rest) return null;
  if (!outcome && !amountNaira && !code) return null;
  return { outcome, amountNaira: amountNaira && amountNaira >= 1 ? amountNaira : undefined, code };
}

/** Code named in a quoted bot question: "#WILDAV" or "Which side for WILDAV". */
export function quotedQuestionCode(quoted: string): string {
  const s = String(quoted ?? "");
  return (s.match(/#([A-Z0-9]{2,10})\b/)?.[1] ||
    s.match(/which side for\s+#?([A-Z0-9]{2,10})\b/i)?.[1] ||
    s.match(/how much (?:on|for)\s+#?([A-Z0-9]{2,10})\b/i)?.[1] || "").toUpperCase();
}

export interface ClearTrade { outcome: "YES" | "NO"; amountNaira: number; code: string | null }

/**
 * Clear trade shapes only. These skip the model entirely, which is the
 * biggest reply delay in the group. Anything ambiguous returns null
 * and the agent handles it with the same money guards.
 * "buy yes 5000" (quoted card), "buy no 2k on #WILBIT",
 * "put 5000 on yes", "yes 5000 on #WILBIT", "5000 on no".
 */
export function parseClearTrade(raw: string, quotedCode = ""): ClearTrade | null {
  // Multi-line quoted messages: "Oya buy 50000 for yes\nMake we use
  // that one close trade" carries the trade on its own line.
  if (/\n/.test(raw)) {
    for (const line of raw.split(/\n+/)) {
      const hit = parseClearTrade(line, quotedCode);
      if (hit) return hit;
    }
    return null;
  }
  let msg = normalizeUsdcAmounts(raw).trim().replace(/\s+/g, " ").replace(/\s+(please|pls)[.!?]*$/i, "");
  // Pidgin lead-ins carry no intent change: "Oya buy 50000 for yes",
  // "abeg put 2k on no", "make we buy yes 5000", "i wan stake 3k".
  msg = msg.replace(/^(?:oya|abeg|please|pls|make we|make i|let'?s|i wan|i want to|i go|na)\s+/i, "");
  const amt = "(?:₦|ngn\\s*)?(\\d[\\d,]*(?:\\.\\d+)?)\\s*(k)?";
  const code = "(?:\\s+(?:on\\s+)?#?([a-z0-9]{2,10}))?";
  const shapes: [RegExp, number, number, number][] = [
    // [pattern, outcome group, amount group, code group] amount k is next group
    [new RegExp(`^(?:buy|trade|put|stake|play)\\s+(yes|no)\\s+(?:with\\s+)?${amt}${code}[.!?]*$`, "i"), 1, 2, 4],
    // "buy yes WILBITBF 69908" (code before amount, screenshot shape)
    [new RegExp(`^(?:buy|trade|put|stake|play)\\s+(yes|no)\\s+(?:on\\s+)?#?([a-z0-9]{2,10})\\s+(?:with\\s+)?${amt}[.!?]*$`, "i"), 1, 3, 2],
    [new RegExp(`^(?:buy|put|stake|play|use)\\s+${amt}\\s+(?:on\\s+|for\\s+)?(yes|no)(?:\\s+side)?${code}[.!?]*$`, "i"), 3, 1, 4],
    [new RegExp(`^use\\s+${amt}\\s+(?:to\\s+)?(?:buy|put|stake)\\s+(yes|no)${code}[.!?]*$`, "i"), 3, 1, 4],
    [new RegExp(`^${amt}\\s+for\\s+(yes|no)(?:\\s+side)?${code}[.!?]*$`, "i"), 3, 1, 4],
    [new RegExp(`^(yes|no)\\s+${amt}${code}[.!?]*$`, "i"), 1, 2, 4],
    [new RegExp(`^${amt}\\s+on\\s+(yes|no)${code}[.!?]*$`, "i"), 3, 1, 4],
  ];
  for (const [re, og, ag, cg] of shapes) {
    const m = msg.match(re);
    if (!m) continue;
    const amountNaira = Math.round(Number(m[ag].replace(/,/g, "")) * (m[ag + 1] ? 1000 : 1));
    if (!amountNaira || amountNaira < 1) return null;
    const found = (m[cg] || "").toUpperCase();
    // A trailing word that is not a code shape is not a market.
    if (found && /^(YES|NO|PLEASE|PLS|NOW|TODAY)$/.test(found)) return null;
    return { outcome: m[og].toUpperCase() as "YES" | "NO", amountNaira, code: found || quotedCode || null };
  }
  return null;
}

/**
 * "Close trade" in group talk means finalize the trade just discussed
 * ("Make we use that one close trade" after "Oya buy 50000 for yes"),
 * or cash out a position. Either way it must never reach the model as
 * generic chat. The route merges pending/quoted/history context and
 * asks for the missing piece instead of guessing with money.
 */
export function isCloseTradeIntent(raw: string): boolean {
  const msg = raw.trim().replace(/\s+/g, " ");
  return /\b(close|finish|complete|confirm|finali[sz]e|execute|run am|do am)\b[^.]{0,40}\b(trade|bet|position|that one|am)\b/i.test(msg)
    || /\b(cash ?out|sell my (?:position|shares)|exit (?:the )?trade)\b/i.test(msg)
    || /^(?:make we )?(?:use that one|use am|that one)\b[^.]{0,30}\b(close|trade)\b/i.test(msg);
}

/**
 * Founder recognition (2026-12-24). Digital Dealer (Mack) founded
 * UniPred and is its admin. Identity comes only from the linked
 * account's profiles.is_admin flag, checked by the route. A claim in
 * chat proves nothing, so claims from anyone else get a polite
 * correction and claims from the verified founder get confirmed.
 * Returns null for anything that is not about founder/admin identity,
 * so normal conversation and trades are untouched.
 */
export type FounderSender = "founder" | "linked" | "unlinked";

export function founderReply(raw: string, sender: FounderSender): string | null {
  const msg = raw.trim().replace(/\s+/g, " ");
  if (msg.length > 90) return null;
  // A trade instruction that happens to mention admin/founder is a
  // trade, not an identity claim. Let the trade path handle it.
  if (/\b(buy|trade|stake|put)\b[^.]{0,40}\d/i.test(msg)) return null;
  const pidgin = /\b(wetin|dey|oya|abeg|na me|na who|sabi|sef|sha)\b/i.test(msg);
  const founder = sender === "founder";

  // "who am i" / "do you know me" / "you sabi me"
  if (/^(who am i|do you know (me|who i am)|you sabi me|you know me)[?!. ]*$/i.test(msg)) {
    if (founder) return pidgin
      ? "Yes na. You be Digital Dealer. You found UniPred and na you be admin."
      : "Yes. You are Digital Dealer. You founded UniPred and you are the admin.";
    return sender === "linked"
      ? "You are a linked UniPred member. Digital Dealer founded UniPred and he is the admin."
      : "I do not know your UniPred account yet. Digital Dealer founded UniPred and he is the admin.";
  }

  // Claims: "i am the founder", "na me be admin for unipred",
  // "i founded unipred", "unipred na my own". Bare "i am admin" is
  // skipped on purpose. That can mean WhatsApp group admin.
  const claim =
    /\b(i am|i'm|i be|na me be|na me|this is)\b[^.]{0,30}\b(founder|owner|creator|ceo)\b/i.test(msg) ||
    /\b(i am|i'm|i be|na me be|na me)\b[^.]{0,40}\badmin\b[^.]{0,30}\bunipred\b/i.test(msg) ||
    /\b(i|na me)\b[^.]{0,20}\b(founded|created|own|build|built)\b[^.]{0,20}\bunipred\b/i.test(msg) ||
    /\bunipred\b[^.]{0,20}\b(na my own|is mine|belongs to me)\b/i.test(msg) ||
    /^am i (the )?(founder|owner|admin)( of unipred)?[?!. ]*$/i.test(msg);
  if (claim) {
    if (founder) return pidgin
      ? "Correct, Digital Dealer. Na you found UniPred and na you be admin. I sabi you from your linked account."
      : "Correct, Digital Dealer. You founded UniPred and you are the admin. I recognise you from your linked account.";
    return pidgin
      ? "No be so. Digital Dealer found UniPred and na him be admin. I only recognise am from him linked admin account."
      : "Not quite. Digital Dealer founded UniPred and he is the admin. I only recognise him from his linked admin account.";
  }

  // Questions: "who founded unipred", "who is the admin",
  // "na who get unipred". Group-admin questions are not about
  // UniPred, so they fall through to normal conversation.
  const aboutGroup = /\b(group|chat|kingsmen)\b/i.test(msg) && !/\bunipred\b/i.test(msg);
  const whoQuestion = !aboutGroup && (
    /\bwho\b[^?]{0,40}\b(founder|founded|creator|created|owner|owns|admin)\b/i.test(msg) ||
    /\bna who\b[^?]{0,30}\b(get|own|create|found)\b/i.test(msg) ||
    /\bwho (get|owns?) (this|unipred)\b/i.test(msg)
  );
  if (whoQuestion) {
    if (founder) return pidgin
      ? "Na you, Digital Dealer. You found UniPred and na you be admin."
      : "You, Digital Dealer. You founded UniPred and you are the admin.";
    return pidgin
      ? "Digital Dealer. Na him found UniPred and na him be admin."
      : "Digital Dealer. He founded UniPred and he is the admin.";
  }

  return null;
}

/**
 * Small talk the model kept failing on ("Are you stressed?" got the
 * generic fallback twice). Deterministic, plain, light Pidgin only
 * when the member writes Pidgin. Returns null for anything else.
 */
export function deterministicSmallTalk(raw: string): string | null {
  const msg = raw.trim().replace(/\s+/g, " ");
  const pidgin = /\b(wetin|dey|oya|abeg|no wahala|wahala|sef|sha|na so|e be like)\b/i.test(msg);
  if (/\b(are you|you dey|you) (stressed|stress|tired|vex|angry|upset|sick|hungry|bored|sleeping|asleep)\b/i.test(msg)
      || /^(stressed|stress|tired|vexed)[?!. ]*$/i.test(msg))
    return pidgin
      ? "I no stress at all. Na market I dey watch. Which side you dey eye?"
      : "Not stressed at all. I am watching the markets. Which side are you eyeing?";
  if (/\b(i am|i'm|i dey) (stressed|tired|vex|angry|upset|bored|hungry)\b/i.test(msg))
    return pidgin
      ? "Sorry about that one. Rest small. When you ready, reply \"show markets\" make we find better side."
      : "Sorry to hear that. Rest a bit. When you are ready, reply \"show markets\" and we will find a good side.";
  if (/^(wetin dey sup|wetin dey happen|how far|how body|you dey alright|you alright)[?!. ]*$/i.test(msg))
    return "We dey. Markets dey open and people dey take positions. Reply \"show markets\" make you see them.";
  if (/\b(you (?:too )?(?:slow|dumb|useless|annoying)|why (?:are )?you (?:slow|not replying|ghosting))\b/i.test(msg))
    return pidgin
      ? "No vex. I dey here now. Talk wetin you want make I do."
      : "Fair point. I am here now. Tell me what you want me to do.";
  return null;
}
