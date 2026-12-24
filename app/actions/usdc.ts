"use server";

import { revalidatePath } from "next/cache";
import { getViewer } from "@/lib/auth";
import { friendlyError } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import type { ActionResult } from "@/lib/types";

export async function registerElysiumAddress(address: string): Promise<ActionResult<string>> {
  const viewer = await getViewer();
  if (!viewer) return { ok: false, error: "Please log in." };
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) return { ok: false, error: "Invalid Elysium address." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_elysium_address", { p_address: address });
  if (error) return { ok: false, error: friendlyError(error.message) };
  revalidatePath("/wallet");
  return { ok: true, value: address };
}

export async function savePayoutAddress(address: string, source: "passkey" | "external"): Promise<ActionResult<string>> {
  const viewer = await getViewer();
  if (!viewer) return { ok: false, error: "Please log in." };
  const { validatePayoutAddress } = await import("@/lib/address");
  const checked = validatePayoutAddress(address);
  if (!checked.ok) return { ok: false, error: checked.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_payout_address", {
    p_address: checked.address,
    p_source: source,
  });
  if (error) return { ok: false, error: friendlyError(error.message) };
  revalidatePath("/settings");
  revalidatePath("/wallet");
  return { ok: true, value: checked.address };
}
