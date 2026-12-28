import type { Metadata } from "next";
import Link from "next/link";
import { Container } from "@/components/Container";
import {
  fetchTaoswapProof,
  runResearch,
  subnetStatus,
  type ResearchMode,
  type TaoswapProof,
} from "@/lib/bittensor";

export const metadata: Metadata = { title: "Bittensor research · UniPred" };
export const dynamic = "force-dynamic";

const MODES: { id: ResearchMode; label: string; hint: string }[] = [
  { id: "draft", label: "Draft a market", hint: "Topic in, fair YES/NO market out" },
  { id: "verify", label: "Verify a headline", hint: "Check a claim against live sources" },
  { id: "explain", label: "Explain the chance", hint: "What moves YES, in plain words" },
];

function Chip({ label, state, on }: { label: string; state: string; on: boolean }) {
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
        on ? "bg-brand/15 text-brand" : "bg-white/10 text-muted"
      }`}
    >
      {label}: {state}
    </span>
  );
}

function fmt(value: number | null, digits = 2): string {
  return value === null
    ? "—"
    : value.toLocaleString("en-US", { maximumFractionDigits: digits });
}

function TaoswapCard({ proof }: { proof: TaoswapProof }) {
  const { subnet, latestTrade, dailyCandle } = proof;
  return (
    <section className="mt-4 rounded-3xl border border-brand/30 bg-brand/5 p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-extrabold text-white">Live Bittensor proof · SN64 {subnet.name}</h2>
        <span className="rounded-full bg-brand/15 px-2 py-0.5 text-xs font-semibold text-brand">
          Taoswap free API · no key
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">
        Live subnet data fetched {proof.fetchedAt.replace("T", " ").slice(0, 19)} UTC. This is
        Bittensor network data, not Chutes model inference.
      </p>
      {subnet.description && <p className="mt-2 text-sm text-muted">{subnet.description}</p>}
      <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-3">
        <div><dt className="text-xs text-muted">Alpha price</dt><dd className="font-bold text-white">{fmt(subnet.alphaPriceTao, 6)} TAO</dd></div>
        <div><dt className="text-xs text-muted">24h change</dt><dd className="font-bold text-white">{fmt(subnet.priceChange24hPercent)}%</dd></div>
        <div><dt className="text-xs text-muted">Emission share</dt><dd className="font-bold text-white">{fmt(subnet.emissionPercent)}%</dd></div>
        <div><dt className="text-xs text-muted">Market cap</dt><dd className="font-bold text-white">{fmt(subnet.marketCapTao, 0)} TAO</dd></div>
        <div><dt className="text-xs text-muted">Holders</dt><dd className="font-bold text-white">{fmt(subnet.holders, 0)}</dd></div>
        <div><dt className="text-xs text-muted">Active miners</dt><dd className="font-bold text-white">{fmt(subnet.activeMiners, 0)}</dd></div>
      </dl>
      {latestTrade && (
        <p className="mt-3 text-xs text-muted">
          Latest SN64 trade: {latestTrade.side} {fmt(latestTrade.alpha, 4)} alpha for{" "}
          {fmt(latestTrade.tao, 4)} TAO · block {fmt(latestTrade.block, 0)} ·{" "}
          {latestTrade.timestamp.replace("T", " ").slice(0, 19)} UTC
        </p>
      )}
      {dailyCandle && (
        <p className="mt-1 text-xs text-muted">
          Latest daily candle close {fmt(dailyCandle.closeTaoPerAlpha, 6)} TAO/alpha · volume{" "}
          {fmt(dailyCandle.volumeTao)} TAO
        </p>
      )}
      <p className="mt-3 flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {proof.endpoints.map((endpoint, i) => (
          <a key={endpoint} href={endpoint} target="_blank" rel="noreferrer" className="font-semibold text-brand">
            {["Subnet data", "Latest trade", "Daily candle"][i]} ↗
          </a>
        ))}
      </p>
    </section>
  );
}

export default async function BittensorPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; mode?: string }>;
}) {
  const params = await searchParams;
  const q = (params.q ?? "").trim().slice(0, 300);
  const mode: ResearchMode =
    params.mode === "verify" || params.mode === "explain" ? params.mode : "draft";
  const status = subnetStatus();
  const [proof, result] = await Promise.all([
    fetchTaoswapProof().catch(() => null),
    q ? runResearch(mode, q) : Promise.resolve(null),
  ]);

  return (
    <Container narrow>
      <p className="text-xs font-bold uppercase tracking-wide text-brand">Bittensor research</p>
      <h1 className="mt-1 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
        Research before you trade
      </h1>
      <p className="mt-1 text-sm text-muted">
        Taoswap gives free, no-key live SN64 subnet data below. Desearch (SN22) finds sources,
        Chutes (SN64) inference drafts and explains when its account can answer, and Synth (SN50)
        adds a probabilistic price forecast for BTC, ETH, SOL and gold. Markets themselves do not
        change: same YES/NO, same chance percent.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <Chip label="Taoswap SN64 data" state={proof ? "live" : "unavailable"} on={Boolean(proof)} />
        <Chip label="Desearch SN22" state={status.desearch ? "key set" : "key needed"} on={status.desearch} />
        <Chip label="Chutes SN64 inference" state={status.chutes ? "key set" : "key needed"} on={status.chutes} />
        <Chip label="Synth SN50" state={status.synth ? "key set" : "key needed"} on={status.synth} />
      </div>

      {proof ? (
        <TaoswapCard proof={proof} />
      ) : (
        <p className="mt-4 rounded-2xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-100">
          Taoswap live SN64 data is temporarily unavailable. No live subnet data is being claimed.
        </p>
      )}

      <form method="get" className="mt-5 rounded-3xl border border-line bg-card p-5">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Research mode">
          {MODES.map((m) => (
            <label
              key={m.id}
              className={`cursor-pointer rounded-full border px-3 py-1.5 text-sm font-semibold ${
                mode === m.id
                  ? "border-brand bg-brand/15 text-brand"
                  : "border-line text-muted"
              }`}
            >
              <input type="radio" name="mode" value={m.id} defaultChecked={mode === m.id} className="sr-only" />
              {m.label}
            </label>
          ))}
        </div>
        <p className="mt-2 text-xs text-muted">{MODES.find((m) => m.id === mode)?.hint}</p>
        <textarea
          name="q"
          defaultValue={q}
          rows={3}
          maxLength={300}
          placeholder="e.g. Will BTC close above $120,000 this week?"
          className="mt-3 w-full rounded-2xl border border-line bg-black/30 p-3 text-sm text-white placeholder:text-muted"
        />
        <button
          type="submit"
          className="mt-3 w-full rounded-full bg-brand px-4 py-2.5 text-sm font-bold text-black"
        >
          Run research
        </button>
      </form>

      {result && (
        <section className="mt-4 rounded-3xl border border-line bg-card p-5">
          <div className="flex flex-wrap gap-2 text-xs">
            {result.usedSubnets.map((s) => (
              <span key={s} className="rounded-full bg-brand/15 px-2 py-0.5 font-semibold text-brand">
                {s}
              </span>
            ))}
            {result.fallback && (
              <span className="rounded-full bg-amber-400/15 px-2 py-0.5 font-semibold text-amber-200">
                Written answer: labelled fallback, Chutes inference did not answer
              </span>
            )}
          </div>
          <p className="mt-3 whitespace-pre-line break-words text-sm leading-relaxed text-white [overflow-wrap:anywhere]">
            {result.answer}
          </p>
          {result.fallback && result.errors.length > 0 && (
            <p className="mt-3 break-words rounded-2xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-100 [overflow-wrap:anywhere]">
              {result.errors[result.errors.length - 1]}
            </p>
          )}

          {result.synth && (
            <div className="mt-4 rounded-2xl border border-line bg-black/30 p-4 text-sm text-muted">
              <p className="font-bold text-white">Synth SN50 · {result.synth.asset} 24h forecast</p>
              <p className="mt-1">
                Current {result.synth.currentPrice ?? "—"} · Median {result.synth.median24h ?? "—"} ·
                Range (p35–p65) {result.synth.p35 ?? "—"} to {result.synth.p65 ?? "—"}
              </p>
              <p className="mt-1">{result.synth.directionNote}</p>
            </div>
          )}

          {result.sources.length > 0 && (
            <div className="mt-4">
              <h2 className="text-sm font-bold text-white">Sources</h2>
              <ul className="mt-2 space-y-2">
                {result.sources.map((s) => (
                  <li key={s.url} className="text-sm">
                    <a href={s.url} target="_blank" rel="noreferrer" className="font-semibold text-brand">
                      {s.title || s.url}
                    </a>
                    {s.snippet && <p className="text-xs text-muted">{s.snippet.slice(0, 220)}</p>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <Link
            href="/propose"
            className="mt-4 inline-block rounded-full bg-brand px-4 py-2 text-sm font-bold text-black"
          >
            Propose this market
          </Link>
        </section>
      )}

      <p className="mt-4 text-xs text-muted">
        Research is information, not financial advice. A subnet forecast can be wrong; the market
        chance percent is what traders collectively think right now.
      </p>
    </Container>
  );
}
