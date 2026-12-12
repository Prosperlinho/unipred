import "server-only";
import { env, isAiConfigured } from "@/lib/env";
import type { NewsItem } from "@/lib/news";
import { CATEGORIES, type Category } from "@/lib/types";

export { isAiConfigured };

export interface AiMarketFields {
  question: string;
  criteria: string;
  source: string;
  category: Category;
  closesInHours: number;
  confidence: number;
  reasoning: string;
}

export interface AiNewsDraft extends AiMarketFields {
  articleUrl: string;
}

const CATEGORY_LIST = CATEGORIES.join(" | ");

const MARKET_RULES = `
You draft binary (YES/NO) prediction markets for UniPred, a Nigerian campus prediction market.

Hard rules for every market:
- The question MUST be a clear Yes/No question, 12-160 characters, ending with "?".
- "criteria" is the exact YES condition, 10-300 characters, one checkable event. No opinions ("best", "popular"), no private individuals, no vague words.
- "source" is the official place the result can be checked, 2-200 characters. Prefer the publishing outlet's official website/section (e.g. "Punch Nigeria's official website, punchng.com"). Never use social media rumours as the only source.
- "category" MUST be exactly one of: ${CATEGORY_LIST}.
- "closes_in_hours" is an integer from 1 to 336 (14 days). It must be after the outcome is realistically known. Prefer 24-168.
- "confidence" is 0 to 1: how confident you are that this is a fair, resolvable market.
- "reasoning" is one short sentence for the human reviewer. Never shown to traders.

Do NOT draft markets about:
- death, injury, illness, crime victims, minors, private people, sexual content, or violence as entertainment
- something that has already happened or is already decided
- outcomes that cannot be verified from a public official source
- internal/secret information, rumours, or unverifiable claims
- "will X comment/post/respond" unless a specific public event is scheduled

It is better to return fewer good markets than many weak ones. If a story is not suitable, skip it. Never invent facts, dates, names or numbers that are not in the input.
`.trim();

function endpoint(): string {
  return `${env.aiBaseUrl.replace(/\/+$/, "")}/chat/completions`;
}

function extractJson(content: string): Record<string, unknown> {
  const fenced = content.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const raw = fenced?.[1] ?? content;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The AI did not return usable JSON. Try again.");
  try {
    return JSON.parse(raw.slice(start, end + 1)) as Record<string, unknown>;
  } catch {
    throw new Error("The AI returned malformed JSON. Try again.");
  }
}

/** Statuses that usually mean "busy", not "bad request": worth one more try. */
const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Short exponential backoff (with jitter) so a demand spike can clear. */
function backoff(attempt: number, retryAfterSeconds?: number): number {
  const header = retryAfterSeconds && retryAfterSeconds > 0 ? Math.min(retryAfterSeconds * 1000, 8000) : 0;
  return header || 800 * 2 ** (attempt - 1) + Math.floor(Math.random() * 400);
}

async function requestModel(system: string, user: string): Promise<Response> {
  return fetch(endpoint(), {
    method: "POST",
    headers: {
      authorization: `Bearer ${env.aiApiKey}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: env.aiModel,
      temperature: 0.3,
      max_tokens: 3000,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
    signal: AbortSignal.timeout(40_000),
  });
}

async function callModel(system: string, user: string): Promise<Record<string, unknown>> {
  if (!isAiConfigured) {
    throw new Error("AI is not configured. Add AI_API_KEY (and optionally AI_BASE_URL / AI_MODEL) to the environment.");
  }

  let lastError = "Could not reach the AI provider.";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let res: Response;
    try {
      res = await requestModel(system, user);
    } catch (e) {
      const timedOut = e instanceof Error && e.name === "TimeoutError";
      lastError = timedOut ? "The AI took too long. Try again." : "Could not reach the AI provider.";
      // Network hiccups get one retry; timeouts are costly, so do not repeat them.
      if (!timedOut && attempt < 2) {
        await wait(backoff(attempt));
        continue;
      }
      throw new Error(lastError);
    }

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const detail = body.replace(/\s+/g, " ").slice(0, 180);
      lastError = `AI request failed (${res.status})${detail ? `: ${detail}` : "."}`;

      if (RETRYABLE_STATUS.has(res.status) && attempt < MAX_ATTEMPTS) {
        const retryAfter = Number(res.headers.get("retry-after"));
        await wait(backoff(attempt, Number.isFinite(retryAfter) ? retryAfter : undefined));
        continue;
      }
      if (res.status === 429 || res.status === 503) {
        throw new Error("The AI provider is busy right now. Please try again in a minute.");
      }
      throw new Error(lastError);
    }

    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const content = json.choices?.[0]?.message?.content;
    if (!content) throw new Error("The AI returned an empty response. Try again.");
    return extractJson(content);
  }

  throw new Error(lastError);
}

function text(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

function toNumber(value: unknown, fallback: number): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function toCategory(value: unknown, fallback: Category): Category {
  const raw = text(value, 40);
  return (CATEGORIES as readonly string[]).includes(raw) ? (raw as Category) : fallback;
}

/** Turn one raw object into clean fields, or drop it if it breaks the hard rules. */
function validateFields(raw: Record<string, unknown>, fallbackCategory: Category): AiMarketFields | null {
  let question = text(raw.question, 200);
  if (!question.endsWith("?")) question = `${question.replace(/[.?!]+$/, "")}?`;
  const criteria = text(raw.criteria, 320).replace(/\.$/, "");
  const source = text(raw.source, 220);
  const category = toCategory(raw.category, fallbackCategory);

  if (question.length < 12 || question.length > 160) return null;
  if (!question.endsWith("?")) return null;
  if (criteria.length < 10 || criteria.length > 300) return null;
  if (source.length < 2 || source.length > 200) return null;
  if (/\[[^\]]*\]/.test(question + criteria + source)) return null;

  return {
    question,
    criteria,
    source,
    category,
    closesInHours: Math.round(Math.min(336, Math.max(1, toNumber(raw.closes_in_hours ?? raw.closesInHours, 72)))),
    confidence: Math.min(1, Math.max(0, toNumber(raw.confidence, 0.5))),
    reasoning: text(raw.reasoning, 240),
  };
}

interface NewsPromptItem {
  id: string;
  feed: string;
  title: string;
  summary: string;
  url: string;
}

function newsPrompt(items: NewsItem[]): NewsPromptItem[] {
  return items.map((item) => ({
    id: item.id,
    feed: item.feedName,
    title: item.title,
    summary: item.summary.slice(0, 360),
    url: item.url,
  }));
}

/**
 * Ask the model for up to `max` market ideas from the supplied headlines.
 * Only drafts whose article URL came from the input are returned.
 */
export async function draftMarketsFromNews(items: NewsItem[], max = 8): Promise<AiNewsDraft[]> {
  if (items.length === 0) return [];
  const byUrl = new Map(items.map((item) => [item.url, item]));
  const today = new Date().toISOString().slice(0, 10);

  const system = `${MARKET_RULES}

You will receive a JSON array of recent news items. Pick the best ones for a prediction market.
Return ONLY a JSON object shaped like:
{"drafts":[{"article_url":"<exact url from the input>","question":"...?","criteria":"...","source":"...","category":"...","closes_in_hours":72,"confidence":0.8,"reasoning":"..."}]}
Return at most ${max} drafts. It is fine to return an empty array.`;

  const user = `Today is ${today} (Africa/Lagos). Recent news items:\n${JSON.stringify(newsPrompt(items), null, 2)}`;

  const json = await callModel(system, user);
  const rawDrafts = Array.isArray(json.drafts) ? json.drafts : [];

  const drafts: AiNewsDraft[] = [];
  const seen = new Set<string>();
  for (const entry of rawDrafts) {
    if (!entry || typeof entry !== "object") continue;
    const raw = entry as Record<string, unknown>;
    const url = text(raw.article_url ?? raw.articleUrl, 600);
    const item = byUrl.get(url);
    if (!item || seen.has(url)) continue;
    const fields = validateFields(raw, item.categoryHint);
    if (!fields) continue;
    seen.add(url);
    drafts.push({ ...fields, articleUrl: url });
    if (drafts.length >= max) break;
  }
  return drafts;
}

/**
 * Draft fields from a single headline, link or idea typed by a proposer.
 * Returns a readable error instead of a partial market when the model fails.
 */
export async function draftMarketFromText(input: string, categoryHint?: Category): Promise<AiMarketFields> {
  const cleanInput = input.replace(/\s+/g, " ").trim().slice(0, 800);
  if (cleanInput.length < 8) throw new Error("Paste a headline or describe the market idea first.");

  const system = `${MARKET_RULES}

The user gives you a headline, news link or rough idea. Turn it into ONE market.
Return ONLY a JSON object shaped like:
{"market":{"question":"...?","criteria":"...","source":"...","category":"...","closes_in_hours":72,"confidence":0.7,"reasoning":"..."}}
If the idea is too vague or unsuitable, return {"market":null,"reason":"..."}.`;

  const user = `Idea or headline: ${cleanInput}\nPreferred category: ${categoryHint ?? "pick the best fit"}`;
  const json = await callModel(system, user);
  const raw = json.market;
  if (!raw || typeof raw !== "object") {
    const reason = text(json.reason, 200);
    throw new Error(reason || "The AI could not turn that into a fair Yes/No market. Add more detail and try again.");
  }
  const fields = validateFields(raw as Record<string, unknown>, categoryHint ?? "Politics & News");
  if (!fields) throw new Error("The AI's draft did not pass the market rules. Try rephrasing with more detail.");
  return fields;
}

export interface StoryInput {
  title: string;
  summary: string;
  url?: string;
}

/**
 * Turn one news story (headline, article text or a fetched link) into up to
 * `max` different Yes/No markets. Returns an empty array when nothing is suitable.
 */
export async function draftMarketsFromStory(story: StoryInput, max = 3): Promise<AiMarketFields[]> {
  const title = story.title.replace(/\s+/g, " ").trim().slice(0, 300);
  const summary = story.summary.replace(/\s+/g, " ").trim().slice(0, 2000);
  if (title.length < 8 && summary.length < 8) return [];

  const today = new Date().toISOString().slice(0, 10);
  const system = `${MARKET_RULES}

You will receive ONE news story. Draft up to ${max} DIFFERENT prediction markets from it.
- Each market must ask about a different outcome (a decision, a date, a number, who acts first). Never reword the same question.
- Use only facts in the story. If the story fairly supports just one market, return one.
Return ONLY a JSON object shaped like:
{"markets":[{"question":"...?","criteria":"...","source":"...","category":"...","closes_in_hours":72,"confidence":0.8,"reasoning":"..."}],"reason":"..."}
Return at most ${max}. Return {"markets":[]} when the story is unsuitable.`;

  const link = story.url ? `\nArticle link: ${story.url}` : "";
  const user = `Today is ${today} (Africa/Lagos). Story title: ${title}\nStory details: ${summary || "(none)"}${link}`;

  const json = await callModel(system, user);
  const rawMarkets = Array.isArray(json.markets) ? json.markets : [];

  const markets: AiMarketFields[] = [];
  const seen = new Set<string>();
  for (const entry of rawMarkets) {
    if (!entry || typeof entry !== "object") continue;
    const fields = validateFields(entry as Record<string, unknown>, "Politics & News");
    if (!fields) continue;
    const key = fields.question.toLowerCase().replace(/[^a-z0-9 ]/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    markets.push(fields);
    if (markets.length >= max) break;
  }
  return markets;
}
