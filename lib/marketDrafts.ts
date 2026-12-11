import "server-only";
import { draftMarketsFromNews } from "@/lib/ai";
import { env, isAiConfigured } from "@/lib/env";
import { fetchNews, shortlistForPrompt } from "@/lib/news";
import { createAdminClient } from "@/lib/supabase/admin";
import { GENERAL_SCHOOL_ID } from "@/lib/types";

export interface ScanResult {
  created: number;
  considered: number;
  skipped: number;
  errors: string[];
  model: string;
}

/**
 * Fetch the configured news feeds, ask the AI for market ideas, and store the
 * new ones in the admin review queue. Never publishes anything.
 *
 * Used by both the admin "Scan news" button and the daily cron endpoint.
 */
export async function scanNewsIntoDrafts(createdBy: string | null): Promise<ScanResult> {
  if (!isAiConfigured) {
    throw new Error("AI is not configured. Add AI_API_KEY to the environment first.");
  }

  const admin = createAdminClient();
  const { items, errors } = await fetchNews(8);
  if (items.length === 0) {
    throw new Error(`No news items could be loaded.${errors.length ? ` ${errors[0]}` : ""}`);
  }

  const shortlist = shortlistForPrompt(items);
  // Don't ask the model about stories already in the queue (approved or not).
  const cutoff = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const { data: existing, error: existingError } = await admin
    .from("market_drafts")
    .select("article_url")
    .gte("created_at", cutoff)
    .limit(500);
  if (existingError) throw new Error(`Could not check the existing queue: ${existingError.message}`);

  const seen = new Set(((existing ?? []) as Array<{ article_url: string }>).map((row) => row.article_url));
  const fresh = shortlist.filter((item) => !seen.has(item.url));
  if (fresh.length === 0) {
    return { created: 0, considered: shortlist.length, skipped: shortlist.length, errors, model: env.aiModel };
  }

  const drafts = await draftMarketsFromNews(fresh, 8);
  const freshByUrl = new Map(fresh.map((item) => [item.url, item]));
  const rows = drafts.flatMap((draft) => {
    const item = freshByUrl.get(draft.articleUrl);
    if (!item) return [];
    const closesAt = new Date(Date.now() + draft.closesInHours * 3_600_000).toISOString();
    return [
      {
        status: "pending" as const,
        question: draft.question,
        category: draft.category,
        criteria: draft.criteria,
        source: draft.source,
        school_id: GENERAL_SCHOOL_ID,
        closes_at: closesAt,
        headline: item.title,
        article_url: item.url,
        feed_name: item.feedName,
        published_at: item.publishedAt ? new Date(item.publishedAt).toISOString() : null,
        ai_model: env.aiModel,
        confidence: draft.confidence,
        reasoning: draft.reasoning || null,
        created_by: createdBy,
      },
    ];
  });

  if (rows.length === 0) {
    return { created: 0, considered: fresh.length, skipped: fresh.length, errors, model: env.aiModel };
  }

  const { error: insertError } = await admin.from("market_drafts").insert(rows);
  if (insertError) throw new Error(`Could not save the drafts: ${insertError.message}`);

  return {
    created: rows.length,
    considered: fresh.length,
    skipped: fresh.length - rows.length,
    errors,
    model: env.aiModel,
  };
}
