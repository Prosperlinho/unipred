import { timingSafeEqual } from "node:crypto";
import { isAiConfigured } from "@/lib/env";
import { scanNewsIntoDrafts } from "@/lib/marketDrafts";
import { createAdminClient } from "@/lib/supabase/admin";

export const maxDuration = 60;

/**
 * Daily news scan (called by the pg_cron job through /api/... with the shared
 * cron secret). Fills the admin review queue; it never publishes a market.
 */
export async function POST(req: Request) {
  const given = req.headers.get("x-cron-secret") ?? "";
  const admin = createAdminClient();
  const { data } = await admin.from("app_secrets").select("value").eq("key", "cron_secret").maybeSingle<{ value: string }>();
  const expected = data?.value ?? "";
  const ok = expected.length > 0 && given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!ok) return new Response("Forbidden", { status: 403 });
  if (!isAiConfigured) return Response.json({ error: "AI is not configured (AI_API_KEY missing)." }, { status: 503 });

  try {
    const result = await scanNewsIntoDrafts(null);
    return Response.json(result);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "News scan failed." }, { status: 500 });
  }
}
