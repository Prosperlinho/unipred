// Deterministic plain-talk parsing for the WhatsApp bot.
//
// Members say "create market in kingsmen room: ..." and "show me my
// rooms". The room is named "kingsmen" — the trailing word "room" is
// just how people talk — and a rooms request must never reach the AI
// agent, which once answered it with "Which market and how much?".
// These helpers rewrite clear intents into the canonical commands the
// route handlers already understand, before any model call.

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
        `Two rooms named ${wanted} — use the code:\n` +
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
        fuzzy.map((r) => `🏠 ${r.name} · #${r.invite_code}`).join("\n") +
        `\nReply with the code, e.g. "show #${fuzzy[0].invite_code} markets"`,
    };

  return { error: `No room “${wanted}” among yours. Reply "my rooms" to see them.` };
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
