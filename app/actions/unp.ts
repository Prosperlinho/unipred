"use server";

import { revalidatePath } from "next/cache";
import { getViewer } from "@/lib/auth";
import { friendlyError } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import type { ActionResult } from "@/lib/types";

async function assertAdmin(): Promise<string | null> {
  const viewer = await getViewer();
  return viewer?.profile.is_admin ? null : "Admins only.";
}

export async function setUnpSnapshotDate(iso: string): Promise<ActionResult<string>> {
  const denied = await assertAdmin();
  if (denied) return { ok: false, error: denied };
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return { ok: false, error: "Pick a valid date and time." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_unp_snapshot", { p_at: at.toISOString() });
  if (error) return { ok: false, error: friendlyError(error.message) };
  revalidatePath("/unp");
  revalidatePath("/admin");
  return { ok: true, value: "Snapshot date saved. Announce it in Kingsmen before the date." };
}

export async function runUnpSnapshot(final: boolean): Promise<ActionResult<string>> {
  const denied = await assertAdmin();
  if (denied) return { ok: false, error: denied };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("admin_run_unp_snapshot", { p_final: final });
  if (error) return { ok: false, error: friendlyError(error.message) };
  const r = data as {
    total_unp: number;
    eligible_accounts: number;
    excluded_accounts: number;
    already_final?: boolean;
  };
  revalidatePath("/unp");
  revalidatePath("/admin");
  const head = r.already_final
    ? "Final snapshot was already locked. Nothing changed."
    : final
      ? "Final UNP snapshot locked."
      : "Preview snapshot saved.";
  return {
    ok: true,
    value: `${head} ${Math.round(Number(r.total_unp)).toLocaleString()} UNP across ${r.eligible_accounts} eligible account(s), ${r.excluded_accounts} excluded.`,
  };
}

export async function setUnpExcluded(userId: string, excluded: boolean): Promise<ActionResult<string>> {
  const denied = await assertAdmin();
  if (denied) return { ok: false, error: denied };
  const supabase = await createClient();
  const { error } = await supabase.rpc("admin_set_unp_excluded", {
    p_user: userId,
    p_excluded: excluded,
    p_reason: "Duplicate or farmed account",
  });
  if (error) return { ok: false, error: friendlyError(error.message) };
  revalidatePath("/admin");
  return {
    ok: true,
    value: excluded ? "Account excluded. Run preview again to refresh totals." : "Exclusion removed. Run preview again.",
  };
}
