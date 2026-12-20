import "server-only";
import type { Category } from "@/lib/types";

/**
 * News sources that feed the AI market-drafting queue.
 *
 * These are all public RSS/Atom feeds. Add or remove entries here; no other
 * code needs to change. `category` is only a hint for the model.
 */
export interface NewsFeed {
  id: string;
  name: string;
  url: string;
  /** Used when the publisher's own feed is blocked or down. */
  fallbackUrl?: string;
  category: Category;
}

/** Google News RSS for one publisher, used as a fallback when their RSS is blocked. */
function googleNews(domain: string): string {
  return `https://news.google.com/rss/search?q=site%3A${domain}&hl=en-NG&gl=NG&ceid=NG%3Aen`;
}

export const NEWS_FEEDS: NewsFeed[] = [
  { id: "punch", name: "Punch Nigeria", url: "https://punchng.com/feed/", fallbackUrl: googleNews("punchng.com"), category: "Politics & News" },
  { id: "vanguard", name: "Vanguard Nigeria", url: "https://www.vanguardngr.com/feed/", fallbackUrl: googleNews("vanguardngr.com"), category: "Politics & News" },
  { id: "guardian-ng", name: "The Guardian Nigeria", url: "https://guardian.ng/feed/", fallbackUrl: googleNews("guardian.ng"), category: "Politics & News" },
  { id: "premium-times", name: "Premium Times", url: "https://www.premiumtimesng.com/feed", fallbackUrl: googleNews("premiumtimesng.com"), category: "Politics & News" },
  { id: "channels", name: "Channels Television", url: "https://www.channelstv.com/feed/", fallbackUrl: googleNews("channelstv.com"), category: "Politics & News" },
  { id: "bbc-africa", name: "BBC News Africa", url: "https://feeds.bbci.co.uk/news/world/africa/rss.xml", category: "Politics & News" },
  { id: "bbc-sport", name: "BBC Sport", url: "https://feeds.bbci.co.uk/sport/rss.xml", category: "Football" },
  { id: "complete-sports", name: "Complete Sports", url: "https://www.completesports.com/feed/", fallbackUrl: googleNews("completesports.com"), category: "Football" },
  { id: "techpoint", name: "Techpoint Africa", url: "https://techpoint.africa/feed/", fallbackUrl: googleNews("techpoint.africa"), category: "Tech & Crypto" },
];

export interface NewsItem {
  /** Stable id derived from the article URL. */
  id: string;
  feedId: string;
  feedName: string;
  title: string;
  summary: string;
  url: string;
  publishedAt: number | null;
  categoryHint: Category;
}

const USER_AGENT = "UniPredNewsBot/1.0 (+https://unipred.site; market research)";
const MAX_SUMMARY = 420;

function fromCode(code: number): string {
  return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-f]+);/gi, (_, h: string) => fromCode(Number.parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => fromCode(Number.parseInt(d, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&hellip;/gi, "…")
    .replace(/&mdash;/gi, "—")
    .replace(/&ndash;/gi, "–")
    .replace(/&rsquo;/gi, "’")
    .replace(/&lsquo;/gi, "‘");
}

function stripHtml(input: string): string {
  return input
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ");
}

function clean(input: string): string {
  const value = input.trim().replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  // Some feeds double-escape entities (&amp;nbsp;), so decode twice before stripping.
  return stripHtml(decodeEntities(decodeEntities(value))).replace(/\s+/g, " ").trim();
}

/** First non-empty value for any of the given tag names. */
function tagValue(block: string, names: string[]): string {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i");
    const match = block.match(re);
    if (match?.[1] && match[1].trim()) return match[1];
  }
  return "";
}

/** Atom links live in an attribute, RSS links in the element body. */
function linkValue(block: string): string {
  // Prefer the article link over an Atom "self"/"enclosure" link when several exist.
  const links = [...block.matchAll(/<link\b[^>]*>/gi)].map((match) => match[0]);
  const article = links.find((tag) => !/\brel=["'](self|enclosure|replies|edit)["']/i.test(tag));
  if (article) {
    const href = article.match(/\bhref=["']([^"']+)["']/i)?.[1];
    if (href) return decodeEntities(href).trim();
  }
  return clean(tagValue(block, ["link"]));
}

function parseDate(block: string): number | null {
  const raw = clean(tagValue(block, ["pubDate", "published", "updated", "dc:date", "date"]));
  if (!raw) return null;
  const t = Date.parse(raw);
  return Number.isFinite(t) ? t : null;
}

function parseBlock(block: string, feed: NewsFeed): NewsItem | null {
  const sourceName = clean(tagValue(block, ["source"]));
  let title = clean(tagValue(block, ["title"]));
  const url = linkValue(block);
  if (!title || !/^https?:\/\//i.test(url)) return null;

  // Google News titles/descriptions repeat the publisher, e.g. "… - Punch".
  if (sourceName && title.endsWith(` - ${sourceName}`)) title = title.slice(0, -(sourceName.length + 3)).trim();

  let summary = clean(tagValue(block, ["description", "summary", "content:encoded", "content"]));
  if (summary.startsWith(title)) summary = summary.slice(title.length).trim();
  if (sourceName && summary.endsWith(sourceName)) summary = summary.slice(0, -sourceName.length).trim();

  return {
    id: newsId(url),
    feedId: feed.id,
    feedName: feed.name,
    title,
    summary: summary.slice(0, MAX_SUMMARY),
    url,
    publishedAt: parseDate(block),
    categoryHint: feed.category,
  };
}

/** Parse RSS 2.0 <item> and Atom <entry> blocks without an XML dependency. */
export function parseFeed(xml: string, feed: NewsFeed, limit = 10): NewsItem[] {
  const blocks = [...xml.matchAll(/<item\b[\s\S]*?<\/item>/gi), ...xml.matchAll(/<entry\b[\s\S]*?<\/entry>/gi)].map((m) => m[0]);
  const seen = new Set<string>();
  const items: NewsItem[] = [];
  for (const block of blocks) {
    const item = parseBlock(block, feed);
    if (!item || seen.has(item.url)) continue;
    seen.add(item.url);
    items.push(item);
    if (items.length >= limit) break;
  }
  return items;
}

/** Small stable hash so prompts can refer to items by a short id. */
export function newsId(url: string): string {
  let hash = 2166136261;
  for (let i = 0; i < url.length; i += 1) {
    hash ^= url.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

/**
 * True for a normal public http(s) link. Blocks localhost and private hosts so
 * a pasted link can't be used to make the server fetch internal addresses.
 */
export function isHttpUrl(value: string): boolean {
  const raw = value.trim();
  if (!/^https?:\/\/\S+$/i.test(raw)) return false;
  try {
    const host = new URL(raw).hostname.toLowerCase();
    if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return false;
    if (host === "[::1]" || host === "0.0.0.0") return false;
    if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) return false;
    if (/^172\.(1[6-9]|2\d|3[01])\./.test(host)) return false;
    return true;
  } catch {
    return false;
  }
}

/** Read the first matching <meta name/property="…"> content value. */
function metaContent(html: string, names: string[]): string {
  for (const name of names) {
    const tag = new RegExp(`<meta\\b[^>]*(?:name|property)=["']${name}["'][^>]*>`, "i").exec(html)?.[0];
    if (!tag) continue;
    const content = /\bcontent=["']([^"']*)["']/i.exec(tag)?.[1];
    if (content?.trim()) return decodeEntities(content).replace(/\s+/g, " ").trim();
  }
  return "";
}

export interface ArticleContext {
  url: string;
  title: string;
  summary: string;
}

/**
 * Fetch a pasted article link and pull out its title/description, so the model
 * can draft markets without browsing. Returns null when the page can't be read.
 */
export async function fetchArticleContext(input: string): Promise<ArticleContext | null> {
  const url = input.trim();
  if (!isHttpUrl(url)) return null;

  try {
    const res = await fetch(url, {
      headers: {
        accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
        "user-agent": USER_AGENT,
      },
      signal: AbortSignal.timeout(12_000),
      next: { revalidate: 600 },
    });
    if (!res.ok) return null;

    // Metadata lives in the <head>, so there is no need to read the whole page.
    const html = (await res.text()).slice(0, 250_000);
    const title = clean(metaContent(html, ["og:title", "twitter:title"]) || tagValue(html, ["title"]));
    const summary = clean(metaContent(html, ["og:description", "twitter:description", "description"]));
    if (!title && !summary) return null;
    return { url, title: title.slice(0, 300), summary: summary.slice(0, MAX_SUMMARY) };
  } catch {
    return null;
  }
}

async function fetchFeed(feed: NewsFeed, limit: number): Promise<NewsItem[]> {
  const urls = [feed.url, ...(feed.fallbackUrl ? [feed.fallbackUrl] : [])];
  let lastError = "feed unavailable";

  for (const url of urls) {
    try {
      const res = await fetch(url, {
        headers: {
          accept: "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
          "user-agent": USER_AGENT,
        },
        signal: AbortSignal.timeout(12_000),
        // News changes slowly enough that a 10-minute cache is plenty.
        next: { revalidate: 600 },
      });
      if (!res.ok) {
        lastError = `${feed.name} returned ${res.status}`;
        continue;
      }
      const items = parseFeed(await res.text(), feed, limit);
      if (items.length > 0) return items;
      lastError = `${feed.name} returned no items`;
    } catch (e) {
      lastError = `${feed.name}: ${e instanceof Error ? e.message : "failed"}`;
    }
  }
  throw new Error(lastError);
}

export interface NewsFetchResult {
  items: NewsItem[];
  errors: string[];
}

/** Fetch every configured feed in parallel. A broken feed never blocks the rest. */
export async function fetchNews(limitPerFeed = 8): Promise<NewsFetchResult> {
  const results = await Promise.allSettled(NEWS_FEEDS.map((feed) => fetchFeed(feed, limitPerFeed)));
  const items: NewsItem[] = [];
  const errors: string[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") items.push(...result.value);
    else errors.push(`${NEWS_FEEDS[i].name}: ${result.reason instanceof Error ? result.reason.message : "failed"}`);
  });
  return { items, errors };
}

const NOT_MARKETABLE =
  /\b(opinion|editorial|column|commentary|explainer|review|recap|photos?|pictures|video|podcast|cartoon|quiz|crossword|horoscope|weather forecast|top \d+|list of|how to|ways to|things to know)\b/i;

/** Cheap pre-filter before spending AI tokens: recent, concrete-looking headlines only. */
export function isMarketable(item: NewsItem): boolean {
  if (item.title.length < 22 || item.title.length > 220) return false;
  if (NOT_MARKETABLE.test(item.title)) return false;
  if (item.publishedAt && item.publishedAt < Date.now() - 3 * 86_400_000) return false;
  return true;
}

/**
 * Pick a balanced shortlist: newest first, but at most a few per feed so one
 * busy source (usually Punch) doesn't crowd out the others.
 */
export function shortlistForPrompt(items: NewsItem[], max = 26, perFeed = 5): NewsItem[] {
  const seenTitles = new Set<string>();
  const byFeed = new Map<string, NewsItem[]>();
  for (const item of items.filter(isMarketable)) {
    const key = item.title.toLowerCase().replace(/[^a-z0-9 ]/g, "");
    if (seenTitles.has(key)) continue;
    seenTitles.add(key);
    const list = byFeed.get(item.feedId) ?? [];
    if (list.length < perFeed) list.push(item);
    byFeed.set(item.feedId, list);
  }

  const queues = [...byFeed.values()].map((list) => [...list].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)));
  const picked: NewsItem[] = [];
  // Round-robin across feeds, newest first within each.
  for (let round = 0; picked.length < max; round += 1) {
    let added = false;
    for (const queue of queues) {
      const item = queue[round];
      if (!item) continue;
      picked.push(item);
      added = true;
      if (picked.length >= max) break;
    }
    if (!added) break;
  }
  return picked;
}

const TOPIC_FILLER =
  /\b(draft|market|markets|from|current|recent|latest|news|about|please|today|the|a|an|me|give|make|create)\b/gi;

/** "current NELFUND news and university news" -> ["NELFUND", "university"]. */
function topicQueries(topic: string): string[] {
  const parts = topic
    .split(/\band\b|&|,/i)
    .map((part) => part.replace(TOPIC_FILLER, " ").replace(/\s+/g, " ").trim().slice(0, 80))
    .filter((part) => part.length >= 3);
  return parts.length ? [...new Set(parts)].slice(0, 3) : [topic.trim().slice(0, 80)];
}

/** Bing wraps article links in an apiclick redirect; keep the real article URL. */
function unwrapBingUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const real = parsed.searchParams.get("url");
    return real && isHttpUrl(real) ? real : url;
  } catch {
    return url;
  }
}

/**
 * Research current news for a free-text topic.
 *
 * Google News RSS answers automated requests with 503, so Bing News RSS is
 * the primary source (verified returning current Nigerian stories), Google
 * is tried next, and the configured publisher feeds filtered by keyword are
 * the last resort. A topic like "NELFUND and university" is searched as two
 * queries so one phrase doesn't have to match every word.
 */
export async function researchTopic(topic: string, limit = 14): Promise<NewsItem[]> {
  const queries = topicQueries(topic);
  const found: NewsItem[] = [];

  for (const query of queries) {
    const q = encodeURIComponent(query);
    const sources: NewsFeed[] = [
      {
        id: "research",
        name: "Bing News",
        url: `https://www.bing.com/news/search?q=${q}&format=rss&setlang=en&cc=ng`,
        category: "Politics & News",
      },
      {
        id: "research",
        name: "Google News",
        url: `https://news.google.com/rss/search?q=${q}+when%3A14d&hl=en-NG&gl=NG&ceid=NG%3Aen`,
        category: "Politics & News",
      },
    ];
    for (const source of sources) {
      try {
        const items = await fetchFeed(source, limit);
        if (items.length) {
          found.push(...items.map((item) => ({ ...item, url: unwrapBingUrl(item.url) })));
          break;
        }
      } catch {
        // Try the next source; the publisher-feed fallback below is last.
      }
    }
  }

  if (!found.length) {
    const words = queries
      .join(" ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 4);
    const { items } = await fetchNews(20);
    found.push(
      ...items.filter((item) =>
        words.some((word) => `${item.title} ${item.summary}`.toLowerCase().includes(word)),
      ),
    );
  }

  const cutoff = Date.now() - 21 * 86_400_000;
  const seen = new Set<string>();
  return found
    .filter((item) => !item.publishedAt || item.publishedAt >= cutoff)
    .sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0))
    .filter((item) => {
      const key = item.url || item.title.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, limit);
}
