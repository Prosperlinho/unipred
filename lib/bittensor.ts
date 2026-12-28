import "server-only";

/**
 * Bittensor research layer for UniPred (new work, 2026-12-27).
 *
 * Taoswap's free, no-key Bittensor API always provides live SN64 subnet
 * data (identity, alpha price, latest trade and daily candle) as proof.
 * Three key-gated subnet services sit beside it:
 *  - Desearch (SN22): web search for headline verification.
 *  - Chutes (SN64): OpenAI-compatible inference for drafting/explaining.
 *  - Synth (SN50): probabilistic price forecasts for crypto markets.
 *
 * Taoswap data is not Chutes inference. When inference is unavailable the
 * research answer remains a clearly labelled fallback instead of pretending
 * a model answered. Market structure (AMM, YES/NO, UNP) is untouched; this
 * layer only researches and explains.
 */

export interface ResearchSource {
  title: string;
  url: string;
  snippet: string;
}

export interface SubnetStatus {
  /** Free Taoswap Bittensor data; no key or account needed. */
  taoswap: true;
  desearch: boolean;
  chutes: boolean;
  synth: boolean;
}

export function subnetStatus(): SubnetStatus {
  return {
    taoswap: true,
    desearch: Boolean(process.env.DESEARCH_API_KEY),
    chutes: Boolean(process.env.CHUTES_API_KEY),
    synth: Boolean(process.env.SYNTH_API_KEY),
  };
}

async function fetchJson(url: string, init: RequestInit, timeoutMs = 20000): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    // Never surface raw provider bodies: they can carry JSON, payment
    // addresses and other internals that overflow and confuse the page.
    await res.text().catch(() => "");
    throw new Error(
      res.status === 402
        ? "unavailable right now (account balance is $0)"
        : `unavailable right now (status ${res.status})`,
    );
  }
  return res.json();
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export interface TaoswapProof {
  source: "Taoswap Bittensor API";
  /** This is live subnet data, not Chutes model inference. */
  kind: "live-subnet-data";
  fetchedAt: string;
  subnet: {
    netuid: 64;
    name: string;
    description: string;
    alphaPriceTao: number;
    priceChange24hPercent: number | null;
    marketCapTao: number | null;
    emissionPercent: number | null;
    holders: number | null;
    activeMiners: number | null;
    volume24hTao: number | null;
  };
  latestTrade: {
    timestamp: string;
    side: string;
    tao: number | null;
    alpha: number | null;
    block: number | null;
  } | null;
  dailyCandle: {
    time: number;
    closeTaoPerAlpha: number;
    volumeTao: number | null;
  } | null;
  endpoints: string[];
}

const TAOSWAP_ENDPOINTS = [
  "https://api.taoswap.org/v2/subnets/64/?omit=neurons,conviction,hyperparameters",
  "https://api.taoswap.org/trades/?netuid=64&page_size=1",
  "https://api.taoswap.org/subnet-price-history/?netuid=64&resolution=D&limit=2",
] as const;

function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/**
 * Live SN64 (Chutes subnet) data from Taoswap's free, no-key API.
 * Verified against the public API before shipping. This proves live
 * Bittensor subnet data is flowing; it does not run Chutes inference.
 */
export async function fetchTaoswapProof(): Promise<TaoswapProof> {
  const init: RequestInit = {
    headers: { Accept: "application/json", "User-Agent": "unipred-bittensor-research/1.0" },
    cache: "no-store",
  };
  const [subnetRaw, tradesRaw, candlesRaw] = await Promise.all([
    fetchJson(TAOSWAP_ENDPOINTS[0], init, 10000),
    fetchJson(TAOSWAP_ENDPOINTS[1], init, 10000),
    fetchJson(TAOSWAP_ENDPOINTS[2], init, 10000),
  ]);
  const subnet = asRecord(subnetRaw);
  const identity = asRecord(subnet.identity);
  const alphaPriceTao = numOrNull(subnet.price);
  if (subnet.id !== 64 || !str(subnet.name) || alphaPriceTao === null) {
    throw new Error("Taoswap returned unexpected SN64 subnet data");
  }
  const tradeRows = Array.isArray(asRecord(tradesRaw).results)
    ? (asRecord(tradesRaw).results as unknown[])
    : [];
  const trade = asRecord(tradeRows[0]);
  const candleRows = Array.isArray(asRecord(candlesRaw).results)
    ? (asRecord(candlesRaw).results as unknown[])
    : [];
  const candle = asRecord(candleRows[candleRows.length - 1]);
  const candleClose = numOrNull(candle.close);
  const candleTime = numOrNull(candle.time);
  return {
    source: "Taoswap Bittensor API",
    kind: "live-subnet-data",
    fetchedAt: new Date().toISOString(),
    subnet: {
      netuid: 64,
      name: str(subnet.name),
      description: str(identity.description),
      alphaPriceTao,
      priceChange24hPercent: numOrNull(subnet.price_evolution_h_24),
      marketCapTao: numOrNull(subnet.market_cap),
      emissionPercent: numOrNull(subnet.emission_percent),
      holders: numOrNull(subnet.holders_count),
      activeMiners: numOrNull(subnet.active_miners),
      volume24hTao: numOrNull(subnet.volume_24h),
    },
    latestTrade: str(trade.timestamp)
      ? {
          timestamp: str(trade.timestamp),
          side: str(trade.side) || "trade",
          tao: numOrNull(trade.tao_rao) === null ? null : Number(trade.tao_rao) / 1e9,
          alpha: numOrNull(trade.alpha) === null ? null : Number(trade.alpha) / 1e9,
          block: numOrNull(trade.block),
        }
      : null,
    dailyCandle:
      candleClose !== null && candleTime !== null
        ? { time: candleTime, closeTaoPerAlpha: candleClose, volumeTao: numOrNull(candle.volume) }
        : null,
    endpoints: [...TAOSWAP_ENDPOINTS],
  };
}

/** Desearch SN22 web search. Returns [] when no key is configured. */
export async function desearchSearch(query: string): Promise<ResearchSource[]> {
  const key = process.env.DESEARCH_API_KEY;
  if (!key) return [];
  const data = asRecord(
    await fetchJson("https://api.desearch.ai/search", {
      method: "POST",
      headers: {
        Authorization: key,
        "Content-Type": "application/json",
        "User-Agent": "unipred-research/1.0",
      },
      body: JSON.stringify({ query, count: 8 }),
    }),
  );
  const results = Array.isArray(data.results) ? data.results : [];
  return results
    .map((r) => {
      const row = asRecord(r);
      return {
        title: str(row.title) || str(row.name),
        url: str(row.url) || str(row.link),
        snippet: str(row.snippet) || str(row.description) || str(row.content),
      };
    })
    .filter((r) => r.url.startsWith("http"))
    .slice(0, 8);
}

/** Chutes SN64 chat completion. Returns null when no key is configured. */
export async function chutesComplete(system: string, user: string): Promise<string | null> {
  const key = process.env.CHUTES_API_KEY;
  if (!key) return null;
  const model = process.env.CHUTES_MODEL || "google/gemma-4-26B-A4B-it-TEE";
  const data = asRecord(
    await fetchJson("https://llm.chutes.ai/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        max_tokens: 700,
        temperature: 0.3,
      }),
    }),
  );
  const choices = Array.isArray(data.choices) ? data.choices : [];
  const first = asRecord(choices[0]);
  const message = asRecord(first.message);
  return str(message.content) || null;
}

export interface SynthForecast {
  asset: string;
  currentPrice: number | null;
  median24h: number | null;
  p35: number | null;
  p65: number | null;
  /** Implied chance the price ends higher, from where the median sits. */
  directionNote: string;
}

const SYNTH_ASSETS = ["BTC", "ETH", "SOL", "XAU"] as const;

export function synthAssetFor(text: string): string | null {
  const t = text.toLowerCase();
  if (/\b(btc|bitcoin)\b/.test(t)) return "BTC";
  if (/\b(eth|ethereum)\b/.test(t)) return "ETH";
  if (/\b(sol|solana)\b/.test(t)) return "SOL";
  if (/\b(xau|gold)\b/.test(t)) return "XAU";
  return null;
}

/** Synth SN50 prediction percentiles. Returns null without a key/asset. */
export async function synthForecast(asset: string): Promise<SynthForecast | null> {
  const key = process.env.SYNTH_API_KEY;
  if (!key || !(SYNTH_ASSETS as readonly string[]).includes(asset)) return null;
  const data = asRecord(
    await fetchJson(
      `https://api.synthdata.co/insights/prediction-percentiles?asset=${encodeURIComponent(asset)}`,
      { headers: { Authorization: `Apikey ${key}` } },
    ),
  );
  const future = asRecord(data.forecast_future);
  const percentiles = Array.isArray(future.percentiles) ? future.percentiles : [];
  const last = asRecord(percentiles[percentiles.length - 1]);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const current = num(data.current_price);
  const median = num(last["0.5"]);
  const directionNote =
    current && median
      ? median >= current
        ? "Synth median path ends higher than the current price."
        : "Synth median path ends lower than the current price."
      : "Synth returned a forecast distribution.";
  return {
    asset,
    currentPrice: current,
    median24h: median,
    p35: num(last["0.35"]),
    p65: num(last["0.65"]),
    directionNote,
  };
}

export type ResearchMode = "draft" | "verify" | "explain";

export interface ResearchResult {
  mode: ResearchMode;
  query: string;
  /** What actually answered, including Taoswap live data. Written-answer fallback is separate. */
  usedSubnets: string[];
  fallback: boolean;
  answer: string;
  sources: ResearchSource[];
  synth: SynthForecast | null;
  /** Live SN64 data from Taoswap; separate from Chutes inference. */
  taoswap: TaoswapProof | null;
  /** Short sanitized provider notes. Never raw provider JSON or addresses. */
  errors: string[];
}

const SYSTEM =
  "You are UniPred's research agent. UniPred is a prediction market: YES/NO questions, chance percent, collect if right. " +
  "Never use betting words (stake, odds, winnings, wager). Be plain and short. Never invent facts, dates or numbers; " +
  "use only the sources given and say when they are thin.";

function fallbackAnswer(mode: ResearchMode, query: string, sources: ResearchSource[]): string {
  const clean = query.trim().replace(/\?+$/, "");
  const question = /^(will|can|does|do|is|are|has|have)\b/i.test(clean)
    ? `${clean}?`
    : `Will ${clean} happen?`;
  if (mode === "draft") {
    return [
      `Draft market from your topic: "${question}"`,
      "Set the exact YES condition and the official source that settles it before proposing.",
      "Fallback: Chutes inference did not answer, so this draft was not written by a subnet model. Live Taoswap SN64 data above is network data, not inference.",
    ].join("\n");
  }
  if (mode === "verify") {
    return sources.length
      ? "Sources found below. Read them before trusting the headline."
      : "Fallback: no sources were fetched, so nothing here is verified yet.";
  }
  return "Fallback: Chutes inference did not answer. Live Taoswap SN64 data above is network data, not inference. The chance percent is the market's current YES price: higher percent means traders think YES is more likely. It is not a guarantee.";
}

export async function runResearch(mode: ResearchMode, query: string): Promise<ResearchResult> {
  const used: string[] = [];
  const errors: string[] = [];
  const note = (label: string, e: unknown) =>
    errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`);
  let taoswap: TaoswapProof | null = null;
  try {
    taoswap = await fetchTaoswapProof();
    used.push("Taoswap live SN64 data");
  } catch (e) {
    note("Taoswap live SN64 data", e);
  }

  let sources: ResearchSource[] = [];
  try {
    sources = await desearchSearch(query);
    if (sources.length) used.push("Desearch SN22");
  } catch (e) {
    note("Desearch SN22", e);
    sources = [];
  }

  let synth: SynthForecast | null = null;
  const asset = synthAssetFor(query);
  if (asset) {
    try {
      synth = await synthForecast(asset);
      if (synth) used.push("Synth SN50");
    } catch (e) {
      note("Synth SN50", e);
      synth = null;
    }
  }

  const sourceBlock = sources.length
    ? sources.map((s, i) => `[${i + 1}] ${s.title} (${s.url}) ${s.snippet}`).join("\n")
    : "No web sources available.";
  const synthBlock = synth
    ? `Synth SN50 ${synth.asset}: current ${synth.currentPrice ?? "?"}, median 24h ${synth.median24h ?? "?"}, p35 ${synth.p35 ?? "?"}, p65 ${synth.p65 ?? "?"}. ${synth.directionNote}`
    : "No Synth forecast available.";

  const prompts: Record<ResearchMode, string> = {
    draft: `Topic: ${query}\nSources:\n${sourceBlock}\n${synthBlock}\nDraft one fair YES/NO market: question ending with ?, exact YES condition, official settling source, suggested closing time, and one line on why it is resolvable.`,
    verify: `Headline or claim: ${query}\nSources:\n${sourceBlock}\nSay whether sources support, contradict, or do not settle the claim. Cite source numbers. Flag anything already decided.`,
    explain: `Market or question: ${query}\nSources:\n${sourceBlock}\n${synthBlock}\nExplain in plain words what would make YES more or less likely, what to watch, and how to read the chance percent. No financial advice.`,
  };

  let answer: string | null = null;
  try {
    answer = await chutesComplete(SYSTEM, prompts[mode]);
    if (answer) used.push("Chutes SN64");
    else if (process.env.CHUTES_API_KEY) errors.push("Chutes SN64 inference did not answer.");
  } catch (e) {
    note("Chutes SN64", e);
    answer = null;
  }

  return {
    mode,
    query,
    usedSubnets: used,
    fallback: !answer,
    answer: answer ?? fallbackAnswer(mode, query, sources),
    sources,
    synth,
    taoswap,
    errors,
  };
}
