import "server-only";
import { draftMarketsFromNews, draftMarketsFromStory } from "@/lib/ai";
import { activeAiModel, isAiConfigured } from "@/lib/env";
import { fetchArticleContext, fetchNews, isHttpUrl, researchTopic, shortlistForPrompt } from "@/lib/news";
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
    throw new Error("AI is not configured. Add ANTHROPIC_API_KEY or AI_API_KEY to the environment first.");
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
    return { created: 0, considered: shortlist.length, skipped: shortlist.length, errors, model: activeAiModel };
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
        ai_model: activeAiModel,
        confidence: draft.confidence,
        reasoning: draft.reasoning || null,
        created_by: createdBy,
      },
    ];
  });

  if (rows.length === 0) {
    return { created: 0, considered: fresh.length, skipped: fresh.length, errors, model: activeAiModel };
  }

  const { error: insertError } = await admin.from("market_drafts").insert(rows);
  if (insertError) throw new Error(`Could not save the drafts: ${insertError.message}`);

  return {
    created: rows.length,
    considered: fresh.length,
    skipped: fresh.length - rows.length,
    errors,
    model: activeAiModel,
  };
}

export interface StoryDraftResult {
  /** Drafts actually inserted (after duplicate checks). */
  created: number;
  /** Markets the model produced before duplicate checks. */
  found: number;
  title: string;
  url: string;
  model: string;
}

/**
 * Turn one pasted headline, story or article link into up to three pending
 * drafts. A link is fetched first so the model has the real title and summary.
 * Never publishes anything.
 */
export async function draftStoryIntoQueue(input: string, createdBy: string | null): Promise<StoryDraftResult> {
  if (!isAiConfigured) {
    throw new Error("AI is not configured. Add ANTHROPIC_API_KEY or AI_API_KEY to the environment first.");
  }

  const text = input.replace(/\s+/g, " ").trim();
  if (text.length < 8) throw new Error("Paste a headline, a few lines of the story, or an article link first.");
  if (/^https?:\/\//i.test(text) && !isHttpUrl(text)) {
    throw new Error("That link is not a public web address. Paste the article text instead.");
  }

  const link = isHttpUrl(text) ? text : "";
  const article = link ? await fetchArticleContext(link) : null;
  if (link && !article) {
    throw new Error("That link could not be read (the site may block bots). Paste the headline or a few lines of the story instead.");
  }

  const title = article?.title || text.slice(0, 240);
  const summary = article?.summary || (link ? "" : text);
  const url = article?.url ?? link;

  const markets = await draftMarketsFromStory({ title, summary, url: url || undefined }, 3);
  if (markets.length === 0) {
    return { created: 0, found: 0, title, url, model: activeAiModel };
  }

  const admin = createAdminClient();
  // Keep re-pasting the same story from filling the queue with copies.
  const cutoff = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const { data: existing, error: existingError } = await admin
    .from("market_drafts")
    .select("question")
    .gte("created_at", cutoff)
    .in("status", ["pending", "approved"])
    .limit(500);
  if (existingError) throw new Error(`Could not check the existing queue: ${existingError.message}`);

  const seen = new Set(((existing ?? []) as Array<{ question: string }>).map((row) => row.question.toLowerCase().trim()));
  const rows = markets.flatMap((market) => {
    if (seen.has(market.question.toLowerCase().trim())) return [];
    return [
      {
        status: "pending" as const,
        question: market.question,
        category: market.category,
        criteria: market.criteria,
        source: market.source,
        school_id: GENERAL_SCHOOL_ID,
        closes_at: new Date(Date.now() + market.closesInHours * 3_600_000).toISOString(),
        headline: title,
        article_url: url,
        feed_name: "Pasted story",
        published_at: null,
        ai_model: activeAiModel,
        confidence: market.confidence,
        reasoning: market.reasoning || null,
        created_by: createdBy,
      },
    ];
  });

  if (rows.length > 0) {
    const { error: insertError } = await admin.from("market_drafts").insert(rows);
    if (insertError) throw new Error(`Could not save the drafts: ${insertError.message}`);
  }

  return { created: rows.length, found: markets.length, title, url, model: activeAiModel };
}

/** Research a free-text topic in current news, then draft markets into the queue. */
export async function researchTopicIntoDrafts(topic: string, createdBy: string | null): Promise<ScanResult> {
  if (!isAiConfigured) throw new Error("AI is not configured. Add ANTHROPIC_API_KEY or AI_API_KEY to the environment first.");
  const clean = topic.replace(/\s+/g, " ").trim().slice(0, 200);
  if (clean.length < 3) throw new Error("Tell me what to research, e.g. \"NELFUND and university news\".");
  const items = await researchTopic(clean, 14);
  if (items.length === 0) throw new Error(`No current news found for "${clean}". Try different words.`);
  const admin = createAdminClient();
  const cutoff = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const { data: existing } = await admin.from("market_drafts").select("article_url").gte("created_at", cutoff).limit(500);
  const seen = new Set(((existing ?? []) as Array<{ article_url: string }>).map((r) => r.article_url));
  const fresh = items.filter((i) => !seen.has(i.url));
  if (fresh.length === 0) return { created: 0, considered: items.length, skipped: items.length, errors: [], model: activeAiModel };
  const drafts = await draftMarketsFromNews(fresh, 6);
  const byUrl = new Map(fresh.map((i) => [i.url, i]));
  const rows = drafts.flatMap((draft) => {
    const item = byUrl.get(draft.articleUrl);
    if (!item) return [];
    return [{
      status: "pending" as const, question: draft.question, category: draft.category,
      criteria: draft.criteria, source: draft.source, school_id: GENERAL_SCHOOL_ID,
      closes_at: new Date(Date.now() + draft.closesInHours * 3_600_000).toISOString(),
      headline: item.title, article_url: item.url, feed_name: item.feedName,
      published_at: item.publishedAt ? new Date(item.publishedAt).toISOString() : null,
      ai_model: activeAiModel, confidence: draft.confidence,
      reasoning: draft.reasoning || null, created_by: createdBy,
    }];
  });
  if (rows.length === 0) return { created: 0, considered: fresh.length, skipped: fresh.length, errors: [], model: activeAiModel };
  const { error } = await admin.from("market_drafts").insert(rows);
  if (error) throw new Error(`Could not save the drafts: ${error.message}`);
  return { created: rows.length, considered: fresh.length, skipped: fresh.length - rows.length, errors: [], model: activeAiModel };
}
