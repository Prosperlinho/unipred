"use client";

import { useState, useTransition } from "react";
import { runUnpSnapshot, setUnpExcluded, setUnpSnapshotDate } from "@/app/actions/unp";
import { formatShare, formatUnp } from "@/lib/unp";

export interface UnpAdminRow {
  user_id: string;
  username: string;
  profit_kobo: number;
  resolved_markets: number;
  profit_unp: number;
  activity_unp: number;
  balance_unp: number;
  total_unp: number;
  share_pct: number;
  excluded: boolean;
  exclude_reason: string | null;
}

export interface UnpOverview {
  snapshot_at: string | null;
  settings_status: string;
  sponsor_pool_usdc: number | null;
  snapshot: {
    status: string;
    snapshot_at: string;
    total_unp: number;
    eligible_accounts: number;
    excluded_accounts: number;
  } | null;
  rows: UnpAdminRow[];
}

function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export interface PayoutRow { username: string; payout_address: string; source: string | null; total_unp: number; share_pct: number }
export function UnpPanel({ overview, payoutRows = [] }: { overview: UnpOverview | null; payoutRows?: PayoutRow[] }) {
  const [date, setDate] = useState(toLocalInput(overview?.snapshot_at ?? null));
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const final = overview?.snapshot?.status === "final";

  if (!overview) {
    return (
      <div className="rounded-2xl border border-amber-400/30 bg-amber-400/5 p-4 text-sm text-amber-100">
        UNP tables are not switched on yet. Run migration 0041 in Supabase, then refresh this page. The public UNP page
        already explains the formula and does not crash.
      </div>
    );
  }

  const act = (fn: () => Promise<{ ok: boolean; value?: string; error?: string }>) =>
    start(async () => {
      const r = await fn();
      setMessage(r.ok ? (r.value ?? "Done.") : (r.error ?? "That did not go through."));
    });

  const exportPayouts = () => {
    const head = "username,payout_address,source,total_unp,share_pct";
    const lines = payoutRows.map((r) => [r.username, r.payout_address, r.source ?? "", r.total_unp, r.share_pct].join(","));
    const url = URL.createObjectURL(new Blob([[head, ...lines].join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "unp-payout-addresses.csv";
    a.click();
    URL.revokeObjectURL(url);
  };
  const exportCsv = () => {
    const head = "username,profit_kobo,resolved_markets,profit_unp,activity_unp,balance_unp,total_unp,share_pct,excluded,exclude_reason";
    const lines = overview.rows.map((r) =>
      [
        r.username,
        r.profit_kobo,
        r.resolved_markets,
        r.profit_unp,
        r.activity_unp,
        r.balance_unp,
        r.total_unp,
        r.share_pct,
        r.excluded,
        `"${(r.exclude_reason ?? "").replaceAll('"', '""')}"`,
      ].join(","),
    );
    const url = URL.createObjectURL(new Blob([[head, ...lines].join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "unp-points.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted">
        Profit first: 1 UNP per $1 realised profit, 25 per resolved market, earned balance 0.1 per $1 capped at 250 UNP.
        Bonuses earn zero. UNP decides share of the first sponsor pool, which is{" "}
        {overview.sponsor_pool_usdc ? `$${Number(overview.sponsor_pool_usdc).toLocaleString()} USDC` : "not funded yet"}.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-xs font-semibold text-muted">
          Snapshot date and time
          <input
            type="datetime-local"
            value={date}
            disabled={final || pending}
            onChange={(e) => setDate(e.target.value)}
            className="mt-1 block rounded-xl border border-line bg-bg px-3 py-2 text-sm text-white"
          />
        </label>
        <button
          type="button"
          disabled={final || pending || !date}
          onClick={() => act(() => setUnpSnapshotDate(new Date(date).toISOString()))}
          className="rounded-full border border-line bg-card px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
        >
          Save date
        </button>
        <button
          type="button"
          disabled={final || pending}
          onClick={() => act(() => runUnpSnapshot(false))}
          className="rounded-full border border-line bg-card px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
        >
          Run preview
        </button>
        <button
          type="button"
          disabled={final || pending}
          onClick={() => {
            if (window.confirm("Lock the final UNP snapshot? This cannot be changed after.")) {
              act(() => runUnpSnapshot(true));
            }
          }}
          className="rounded-full bg-brand px-4 py-2 text-sm font-bold text-black disabled:opacity-50"
        >
          {final ? "Final locked" : "Finalise snapshot"}
        </button>
        <button
          type="button"
          onClick={exportCsv}
          className="rounded-full border border-line bg-card px-4 py-2 text-sm font-bold text-white"
        >
          Export CSV
        </button>
        <button type="button" onClick={exportPayouts} className="rounded-full border border-line bg-card px-4 py-2 text-sm font-bold text-white">
          Export payout addresses ({payoutRows.length})
        </button>
      </div>
      {overview.snapshot && (
        <p className="text-xs text-muted">
          {overview.snapshot.status === "final" ? "Final" : "Preview"} snapshot:{" "}
          {formatUnp(overview.snapshot.total_unp)} total, {overview.snapshot.eligible_accounts} eligible,{" "}
          {overview.snapshot.excluded_accounts} excluded.
        </p>
      )}
      {message && <p className="rounded-xl border border-line bg-card p-3 text-sm text-white">{message}</p>}
      <div className="overflow-x-auto rounded-2xl border border-line">
        <table className="w-full min-w-[640px] text-left text-sm">
          <thead className="bg-card-2 text-xs uppercase tracking-wide text-muted">
            <tr>
              <th className="px-3 py-2">Member</th>
              <th className="px-3 py-2">Profit UNP</th>
              <th className="px-3 py-2">Activity</th>
              <th className="px-3 py-2">Balance</th>
              <th className="px-3 py-2">Total</th>
              <th className="px-3 py-2">Share</th>
              <th className="px-3 py-2">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line bg-card">
            {overview.rows.slice(0, 50).map((r) => (
              <tr key={r.user_id} className={r.excluded ? "opacity-50" : ""}>
                <td className="px-3 py-2 font-semibold text-white">
                  @{r.username}
                  {r.excluded && <span className="block text-[11px] font-normal text-amber-300">{r.exclude_reason}</span>}
                </td>
                <td className="px-3 py-2 tabular-nums text-muted">{formatUnp(r.profit_unp)}</td>
                <td className="px-3 py-2 tabular-nums text-muted">
                  {r.resolved_markets} markets · {formatUnp(r.activity_unp)}
                </td>
                <td className="px-3 py-2 tabular-nums text-muted">{formatUnp(r.balance_unp)}</td>
                <td className="px-3 py-2 font-bold tabular-nums text-white">{formatUnp(r.total_unp)}</td>
                <td className="px-3 py-2 tabular-nums text-muted">{formatShare(r.share_pct)}</td>
                <td className="px-3 py-2">
                  {!final && (
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => act(() => setUnpExcluded(r.user_id, !r.excluded))}
                      className="rounded-full border border-line px-3 py-1 text-xs font-bold text-white disabled:opacity-50"
                    >
                      {r.excluded ? "Restore" : "Exclude"}
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
