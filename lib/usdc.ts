/**
 * Testnet USDC display. Internal balances stay in kobo until the real
 * treasury/conversion phase; the USDC figure is the Elysium testnet
 * equivalent at the configured rate and has no real value.
 * Default rate: official USD/NGN about 1,398.16 on 2026-12-24.
 * Admin can update settings.ngn_per_usd (migration 0042).
 */
export const DEFAULT_NGN_PER_USD = 1398.16;

export function koboToUsdc(kobo: number, ngnPerUsd = DEFAULT_NGN_PER_USD): number {
  const rate = ngnPerUsd > 0 ? ngnPerUsd : DEFAULT_NGN_PER_USD;
  return kobo / 100 / rate;
}

export function formatTestnetUsdc(kobo: number, ngnPerUsd = DEFAULT_NGN_PER_USD): string {
  const v = koboToUsdc(kobo, ngnPerUsd);
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function formatUsdcUnits(units: number): string {
  const v = (Number(units) || 0) / 1_000_000;
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
