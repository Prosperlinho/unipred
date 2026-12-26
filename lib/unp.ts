/**
 * UNP testnet airdrop points, profit-first.
 * The database function _unp_calculate (migration 0044) is the source of
 * truth; calculateUnp mirrors it for tests and plain explanations.
 * UNP is not money and not 1:1 with USDC. It decides each member's share
 * of the first sponsor-funded pool.
 */
export interface UnpInput {
  profitKobo: number;
  resolvedMarkets: number;
  balanceKobo: number;
  freeFundsKobo: number;
  hasTraded: boolean;
  excluded?: boolean;
}

export interface UnpBreakdown {
  earnedBalanceKobo: number;
  profitUnp: number;
  activityUnp: number;
  balanceUnp: number;
  totalUnp: number;
}

export const UNP_BALANCE_CAP = 250;
export const NGN_PER_USD = 1398.16;
export const UNP_ACTIVITY_PER_MARKET = 25;

export function calculateUnp(input: UnpInput): UnpBreakdown {
  const earnedBalanceKobo = Math.max(0, input.balanceKobo - input.freeFundsKobo);
  if (input.excluded || !input.hasTraded) {
    return { earnedBalanceKobo, profitUnp: 0, activityUnp: 0, balanceUnp: 0, totalUnp: 0 };
  }
  const profitUnp = Math.max(0, Math.floor(input.profitKobo / 100 / NGN_PER_USD));
  const activityUnp = Math.max(0, input.resolvedMarkets) * UNP_ACTIVITY_PER_MARKET;
  const balanceUnp = Math.min(UNP_BALANCE_CAP, Math.floor((earnedBalanceKobo / 100 / NGN_PER_USD) * 0.1));
  return {
    earnedBalanceKobo,
    profitUnp,
    activityUnp,
    balanceUnp,
    totalUnp: profitUnp + activityUnp + balanceUnp,
  };
}

export interface MyUnp {
  status: "estimated" | "final";
  snapshot_at: string | null;
  sponsor_pool_usdc: number | null;
  total_unp_all: number;
  rank: number;
  username: string | null;
  profit_kobo: number;
  resolved_markets: number;
  balance_kobo: number;
  free_funds_kobo: number;
  earned_balance_kobo: number;
  profit_unp: number;
  activity_unp: number;
  balance_unp: number;
  total_unp: number;
  share_pct: number;
  excluded: boolean;
  exclude_reason: string | null;
}

export function displayUnp(me: MyUnp): UnpBreakdown {
  if (!me.excluded) {
    return {
      earnedBalanceKobo: Number(me.earned_balance_kobo) || 0,
      profitUnp: Number(me.profit_unp) || 0,
      activityUnp: Number(me.activity_unp) || 0,
      balanceUnp: Number(me.balance_unp) || 0,
      totalUnp: Number(me.total_unp) || 0,
    };
  }
  // Excluded accounts (admin) still earned points on their record; show the
  // estimate, while share/rank stay out of the sponsor pool.
  return calculateUnp({
    profitKobo: Number(me.profit_kobo) || 0,
    resolvedMarkets: Number(me.resolved_markets) || 0,
    balanceKobo: Number(me.balance_kobo) || 0,
    freeFundsKobo: Number(me.free_funds_kobo) || 0,
    hasTraded: Number(me.resolved_markets) > 0 || Number(me.profit_kobo) !== 0,
    excluded: false,
  });
}

export function formatUnp(n: number): string {
  return `${Math.round(Number(n) || 0).toLocaleString("en-NG")} UNP`;
}

export function formatShare(pct: number): string {
  const v = Number(pct) || 0;
  if (v > 0 && v < 0.01) return "<0.01%";
  return `${v.toFixed(2)}%`;
}
