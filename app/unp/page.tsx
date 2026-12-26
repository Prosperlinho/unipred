import type { Metadata } from "next";
import Link from "next/link";
import { Container } from "@/components/Container";
import { requireViewer } from "@/lib/auth";
import { formatDate, formatMoney } from "@/lib/format";
import { createClient } from "@/lib/supabase/server";
import { displayUnp, formatShare, formatUnp, type MyUnp } from "@/lib/unp";

export const metadata: Metadata = { title: "UNP points · UniPred" };

interface BoardRow {
  rank: number;
  username: string;
  total_unp: number;
  share_pct: number;
}

function Row({ label, detail, value }: { label: string; detail: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0">
        <p className="text-sm font-semibold text-white">{label}</p>
        <p className="text-xs text-muted">{detail}</p>
      </div>
      <p className="shrink-0 font-bold tabular-nums text-white">{value}</p>
    </div>
  );
}

export default async function UnpPage() {
  await requireViewer("/unp");
  const supabase = await createClient();
  const [mine, board] = await Promise.all([
    supabase.rpc("my_unp_points"),
    supabase.rpc("unp_leaderboard", { p_limit: 20 }),
  ]);
  const setupPending = Boolean(mine.error);
  const me = (mine.data ?? null) as MyUnp | null;
  const shown = me ? displayUnp(me) : null;
  const rows = ((board.data ?? []) as BoardRow[]).filter((r) => Number(r.total_unp) > 0);

  return (
    <Container narrow>
      <h1 className="text-xl font-extrabold tracking-tight text-white sm:text-2xl">UNP points</h1>
      <p className="mt-1 text-sm text-muted">
        Your testnet trading record becomes UNP. UNP is not money and it does not convert to USDC 1:1. It decides your
        share of the first sponsor-funded pool.
      </p>

      {setupPending || !me ? (
        <section className="mt-5 rounded-3xl border border-amber-400/30 bg-amber-400/5 p-5">
          <h2 className="font-bold text-white">Points are being set up</h2>
          <p className="mt-1 text-sm text-muted">
            The formula below is final. Your personal total appears here once the points table is switched on. Keep
            trading. Profit and resolved markets are already being counted from your record.
          </p>
        </section>
      ) : (
        <section className="relative mt-5 overflow-hidden rounded-3xl border border-white/10 bg-linear-to-br from-[#123222] via-card to-card p-5">
          <div className="pointer-events-none absolute -right-10 -top-14 size-48 rounded-full bg-brand/15 blur-3xl" />
          <p className="relative text-xs font-medium text-muted">
            {me.status === "final" ? "Final UNP" : "Estimated UNP so far"}
          </p>
          <p className="relative mt-1 text-[40px] font-black leading-none tabular-nums text-white">
            {formatUnp(shown?.totalUnp ?? 0)}
          </p>
          <div className="relative mt-3 flex flex-wrap gap-2 text-xs">
            {me.excluded ? (
              <span className="rounded-full bg-amber-400/15 px-2 py-0.5 font-semibold text-amber-200">Admin excluded from sponsor pool</span>
            ) : (
              <span className="rounded-full bg-brand/15 px-2 py-0.5 font-semibold text-brand">{formatShare(me.share_pct)} of all UNP</span>
            )}
            {!me.excluded && me.total_unp > 0 && (
              <span className="rounded-full bg-white/10 px-2 py-0.5 font-semibold text-white">Rank #{me.rank}</span>
            )}
            <span className="rounded-full bg-white/10 px-2 py-0.5 font-semibold text-white">
              {me.snapshot_at
                ? `${me.status === "final" ? "Snapshot" : "Snapshot date"}: ${formatDate(me.snapshot_at)}`
                : "Snapshot date not set yet"}
            </span>
          </div>
          {me.excluded && (
            <p className="relative mt-3 rounded-xl border border-amber-400/30 bg-amber-400/5 p-3 text-xs text-amber-100">
              Your earned UNP shows above. This account is excluded from the sponsor pool: {me.exclude_reason ?? "under review"}.
            </p>
          )}
          <p className="relative mt-3 text-xs text-muted">
            {me.sponsor_pool_usdc
              ? `Sponsor pool: $${Number(me.sponsor_pool_usdc).toLocaleString()} USDC. Your share of it follows your UNP share.`
              : "The sponsor pool is not funded yet. Your percentage is what you are earning now."}{" "}
            Example: 2% of all UNP from a $500 pool is $10 USDC.
          </p>
        </section>
      )}

      {me && !setupPending && (
        <section className="mt-4 divide-y divide-line rounded-3xl border border-line bg-card px-5 py-2">
          <Row
            label="Trading profit"
            detail={`${formatMoney(me.profit_kobo)} realised profit. 1 UNP per $1 profit.`}
            value={formatUnp(shown?.profitUnp ?? 0)}
          />
          <Row
            label="Activity"
            detail={`${me.resolved_markets} resolved market${me.resolved_markets === 1 ? "" : "s"} traded. 25 UNP each.`}
            value={formatUnp(shown?.activityUnp ?? 0)}
          />
          <Row
            label="Earned balance"
            detail={`${formatMoney(me.earned_balance_kobo)} above free funds, capped. Small part on purpose.`}
            value={formatUnp(shown?.balanceUnp ?? 0)}
          />
        </section>
      )}

      <section className="mt-4 rounded-3xl border border-line bg-card p-5">
        <h2 className="font-bold text-white">How UNP works</h2>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm text-muted">
          <li>Profit counts most. Activity counts next. Earned balance counts a little, with a cap.</li>
          <li>Welcome bonus, task rewards and invite bonuses earn zero UNP by themselves.</li>
          <li>No trades means zero UNP. One account per person. Duplicate and farmed accounts are removed.</li>
          <li>Room markets do not count. Main markets with at least 3 traders count for activity.</li>
          <li>
            {me?.snapshot_at
              ? `Trades after the snapshot date count toward the next round.`
              : "The snapshot date will be announced here and in Kingsmen before it happens."}
          </li>
        </ul>
        <Link href="/markets" className="mt-4 inline-block rounded-full bg-brand px-4 py-2 text-sm font-bold text-black">
          Trade markets
        </Link>
      </section>

      {rows.length > 0 && (
        <section className="mt-4 rounded-3xl border border-line bg-card p-5">
          <h2 className="font-bold text-white">Top UNP</h2>
          <ol className="mt-3 space-y-2">
            {rows.map((r) => (
              <li key={r.rank} className="flex items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate text-white">
                  <span className="mr-2 font-bold text-muted">{r.rank}.</span>@{r.username}
                </span>
                <span className="shrink-0 tabular-nums text-muted">
                  {formatUnp(r.total_unp)} · {formatShare(r.share_pct)}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </Container>
  );
}
