"use server";

import { revalidatePath, updateTag } from "next/cache";
import { getViewer } from "@/lib/auth";
import { friendlyError } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import type { ActionResult, Outcome } from "@/lib/types";

interface BetResult {
  amount_kobo: number;
  balance_kobo: number;
  stake_yes_kobo: number;
  stake_no_kobo: number;
}

/** Puts `amountKobo` from the wallet into the market's YES or NO side. */
export async function placeBet(marketId: string, outcome: Outcome, amountKobo: number): Promise<ActionResult<BetResult>> {
  if (!(await getViewer())) return { ok: false, error: "Please log in to trade." };
  if ((outcome !== "YES" && outcome !== "NO") || !Number.isInteger(amountKobo) || amountKobo <= 0) {
    return { ok: false, error: "Invalid trade." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("place_bet", {
    p_market: marketId,
    p_outcome: outcome,
    p_amount_kobo: amountKobo,
  });
  if (error) return { ok: false, error: friendlyError(error.message) };
  revalidatePath(`/markets/${marketId}`);
  revalidatePath("/");
  revalidatePath("/portfolio");
  revalidatePath("/wallet");
  return { ok: true, value: data as BetResult };
}

interface CashOutResult {
  returned_kobo: number;
  fee_kobo: number;
  balance_kobo: number;
}

/** Takes `percent` of the trade back out of the market before closing, minus the exit fee. */
export async function cashOutBet(marketId: string, outcome: Outcome, percent: number): Promise<ActionResult<CashOutResult>> {
  if (!(await getViewer())) return { ok: false, error: "Please log in." };
  if ((outcome !== "YES" && outcome !== "NO") || !Number.isInteger(percent) || percent < 1 || percent > 100) {
    return { ok: false, error: "Invalid cash-out." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("cash_out_bet", { p_market: marketId, p_outcome: outcome, p_percent: percent });
  if (error) return { ok: false, error: friendlyError(error.message) };
  revalidatePath(`/markets/${marketId}`);
  revalidatePath("/");
  revalidatePath("/portfolio");
  revalidatePath("/wallet");
  updateTag("leaderboard"); // cash-outs count on this week’s leaderboard straight away
  return { ok: true, value: data as CashOutResult };
}
