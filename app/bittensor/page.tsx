import type { Metadata } from "next";
import Link from "next/link";
import { Container } from "@/components/Container";
import { runResearch, subnetStatus, type ResearchMode } from "@/lib/bittensor";

export const metadata: Metadata = { title: "Bittensor research · UniPred" };
export const dynamic = "force-dynamic";

const MODES: { id: ResearchMode; label: string; hint: string }[] = [
  { id: "draft", label: "Draft a market", hint: "Topic in, fair YES/NO market out" },
  { id: "verify", label: "Verify a headline", hint: "Check a claim against live sources" },
  { id: "explain", label: "Explain the chance", hint: "What moves YES, in plain words" },
];

function Chip({ label, on }: { label: string; on: boolean }) {
  return (
    <span
      className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
        on ? "bg-brand/15 text-brand" : "bg-white/10 text-muted"
      }`}
    >
      {label}: {on ? "live" : "key needed"}
    </span>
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
  const result = q ? await runResearch(mode, q) : null;

  return (
    <Container narrow>
      <p className="text-xs font-bold uppercase tracking-wide text-brand">Bittensor research</p>
      <h1 className="mt-1 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
        Research before you trade
      </h1>
      <p className="mt-1 text-sm text-muted">
        Desearch (SN22) finds sources, Chutes (SN64) drafts and explains, Synth (SN50) adds a
        probabilistic price forecast for BTC, ETH, SOL and gold. Markets themselves do not change:
        same YES/NO, same chance percent.
      </p>

      <div className="mt-3 flex flex-wrap gap-2">
        <Chip label="Desearch SN22" on={status.desearch} />
        <Chip label="Chutes SN64" on={status.chutes} />
        <Chip label="Synth SN50" on={status.synth} />
      </div>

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
            {result.usedSubnets.length > 0 ? (
              result.usedSubnets.map((s) => (
                <span key={s} className="rounded-full bg-brand/15 px-2 py-0.5 font-semibold text-brand">
                  {s}
                </span>
              ))
            ) : (
              <span className="rounded-full bg-amber-400/15 px-2 py-0.5 font-semibold text-amber-200">
                Fallback, no subnet answered
              </span>
            )}
          </div>
          <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-white">{result.answer}</p>
          {result.errors.length > 0 && (
            <div className="mt-3 rounded-2xl border border-amber-400/30 bg-amber-400/10 p-3 text-xs text-amber-100">
              {result.errors.map((e) => (
                <p key={e}>{e}</p>
              ))}
            </div>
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
