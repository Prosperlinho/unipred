import "server-only";
import { cache } from "react";
import { isSupabaseConfigured } from "@/lib/env";
import { createClient } from "@/lib/supabase/server";
import { tradeWording } from "@/lib/wording";
import { DEFAULT_SPONSOR_PLACEMENTS, GENERAL_SCHOOL_ID, SPONSOR_PLACEMENTS, type BannerPlacement, type PlatformSettings, type School, type SponsorBanner, type SponsorPlacement } from "@/lib/types";

const DEFAULT_SETTINGS: PlatformSettings = {
  pool_fee_bps: 1000,
  min_trade_kobo: 10_000,
  min_deposit_kobo: 10_000,
  min_withdrawal_kobo: 100_000,
  referral_share_bps: 2000,
  terms_version: 1,
  exit_fee_bps: 1500,
  signup_bonus_kobo: 0,
  ngn_per_usd: 1398.16,
  sponsor_placements: DEFAULT_SPONSOR_PLACEMENTS,
};

export const getSchools = cache(async (): Promise<School[]> => {
  if (!isSupabaseConfigured) return [];
  const supabase = await createClient();
  const { data } = await supabase.from("schools").select("*").order("name");
  return (data ?? []) as School[];
});

export const getSettings = cache(async (): Promise<PlatformSettings> => {
  if (!isSupabaseConfigured) return DEFAULT_SETTINGS;
  const supabase = await createClient();
  const { data } = await supabase
    .from("settings")
    .select("pool_fee_bps, min_trade_kobo, min_deposit_kobo, min_withdrawal_kobo, referral_share_bps, terms_version, exit_fee_bps, signup_bonus_kobo")
    .eq("id", 1)
    .maybeSingle<Omit<PlatformSettings, "ngn_per_usd" | "sponsor_placements">>();
  if (!data) return DEFAULT_SETTINGS;
  // Rate column arrives with migration 0042; tolerate its absence so the
  // site keeps working before the SQL is run.
  const rate = await supabase.from("settings").select("ngn_per_usd").eq("id", 1).maybeSingle<{ ngn_per_usd: number }>();
  const sp = await supabase.from("settings").select("sponsor_placements").eq("id", 1).maybeSingle<{ sponsor_placements: string[] }>();
  const valid = new Set(SPONSOR_PLACEMENTS.map((p) => p.id));
  const placements = Array.isArray(sp.data?.sponsor_placements)
    ? (sp.data.sponsor_placements.filter((p) => valid.has(p as SponsorPlacement)) as SponsorPlacement[])
    : DEFAULT_SPONSOR_PLACEMENTS;
  return { ...data, ngn_per_usd: Number(rate.data?.ngn_per_usd) || DEFAULT_SETTINGS.ngn_per_usd, sponsor_placements: placements };
});

/** Schools UniPred is currently open at: used for pickers and the market feed. */
export const getActiveSchools = cache(async (): Promise<School[]> => {
  const all = await getSchools();
  // Real universities only: "All universities" is for markets, not for members.
  return all.filter((s) => s.active !== false && s.id !== GENERAL_SCHOOL_ID);
});

export function schoolMap(schools: School[]): Record<string, School> {
  return Object.fromEntries(schools.map((s) => [s.id, s]));
}

/** Converts Supabase/Postgres errors into a message safe to show users. */
export function friendlyError(message: string | undefined): string {
  if (!message) return "Something went wrong. Please try again.";
  if (message.includes("duplicate key") && message.includes("username")) return "That username is already taken.";
  if (message.includes("violates check constraint")) return "Some details are invalid. Please check and try again.";
  if (message.includes("JWT") || message.includes("not authenticated")) return "Your session expired. Please log in again.";
  if (/email rate limit|over_email_send_rate_limit|rate limit exceeded/i.test(message)) {
    return "We're getting a lot of sign-ups right now, so our confirmation emails are paused for a few minutes. Please try again shortly.";
  }
  return tradeWording(message);
}

/** Every live sponsor banner for a spot on the site (newest first, up to 10); they take turns in a carousel. */
export const getBanners = cache(async (placement: BannerPlacement): Promise<SponsorBanner[]> => {
  if (!isSupabaseConfigured) return [];
  const supabase = await createClient();
  const { data } = await supabase
    .from("sponsor_banners")
    .select("*")
    .contains("placements", [placement])
    .order("created_at", { ascending: false })
    .limit(10);
  return Array.isArray(data) ? (data as SponsorBanner[]) : [];
});

/** Every live sponsor banner (any placement), newest first: used by the always-visible sponsor bar. */
export const getLiveBanners = cache(async (): Promise<SponsorBanner[]> => {
  if (!isSupabaseConfigured) return [];
  const supabase = await createClient();
  const { data } = await supabase.from("sponsor_banners").select("*").order("created_at", { ascending: false }).limit(12);
  return Array.isArray(data) ? (data as SponsorBanner[]) : [];
});
