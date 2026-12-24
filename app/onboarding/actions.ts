"use server";

import { redirect } from "next/navigation";
import { friendlyError } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";

export async function completeOnboarding(fd: FormData): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc("complete_profile", {
    p_username: String(fd.get("username") ?? "").trim(),
    p_full_name: String(fd.get("full_name") ?? "").trim(),
    p_school_id: String(fd.get("school_id") ?? ""),
    p_date_of_birth: String(fd.get("date_of_birth") ?? ""),
  });
  if (error) redirect(`/login?link=invalid&error=${encodeURIComponent(friendlyError(error.message))}`);
  redirect("/?welcome=1");
}
