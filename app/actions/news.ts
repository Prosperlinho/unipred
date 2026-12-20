"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { draftMarketFromText, type AiMarketFields } from "@/lib/ai";
import { getViewer } from "@/lib/auth";
import { friendlyError } from "@/lib/data";
import { draftStoryIntoQueue, researchTopicIntoDrafts, scanNewsIntoDrafts } from "@/lib/marketDrafts";
import { dispatchNotifications } from "@/lib/notify";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ActionResult, Category, MarketDraft } from "@/lib/types";

async function assertAdmin(): Promise<{ id: string } | string> {
  const viewer = await getViewer();
  if (!viewer?.profile.is_admin) return "Admins only.";
  return { id: viewer.id };
}

/** Matches the wording produced by the propose_market database function. */
function lagosStamp(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")}`;
}

/** Fetch feeds + ask AI for ideas. Admin-only; nothing is published. */
export async function researchAndDraft(topic: string): Promise<ActionResult<{ message: string }>> {
  const admin = await assertAdmin();
  if (typeof admin === "string") return { ok: false, error: admin };
  try {
    const result = await researchTopicIntoDrafts(topic, admin.id);
    revalidatePath("/admin");
    return { ok: true, value: { message: result.created
      ? `Researched current news and drafted ${result.created} market${result.created === 1 ? "" : "s"} — review below.`
      : `Researched ${result.considered} stories but none made a fair market yet. Try different words.` } };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Research failed." };
  }
}

export async function scanNews(): Promise<ActionResult<{ message: string }>> {
  const admin = await assertAdmin();
  if (typeof admin === "string") return { ok: false, error: admin };

  try {
    const result = await scanNewsIntoDrafts(admin.id);
    revalidatePath("/admin");
    if (result.created === 0) {
      return {
        ok: true,
        value: {
          message: `Checked ${result.considered} fresh stories but no new market ideas were good enough. Try again later.`,
        },
      };
    }
    return {
      ok: true,
      value: { message: `${result.created} new draft${result.created === 1 ? "" : "s"} added to the queue (${result.skipped} skipped).` },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The news scan failed." };
  }
}

/**
 * Turn one pasted headline, story or article link into up to three drafts in
 * the review queue. Admin-only; nothing is published.
 */
export async function draftStoryMarkets(input: string): Promise<ActionResult<{ message: string }>> {
  const admin = await assertAdmin();
  if (typeof admin === "string") return { ok: false, error: admin };

  const text = input.trim();
  if (text.length < 8) return { ok: false, error: "Paste a headline, a few lines of the story, or an article link first." };
  if (text.length > 4000) return { ok: false, error: "Keep the story under 4,000 characters." };

  try {
    const result = await draftStoryIntoQueue(text, admin.id);
    revalidatePath("/admin");
    if (result.created === 0) {
      return {
        ok: true,
        value: {
          message:
            result.found === 0
              ? "The AI could not find a fair Yes/No market in that story. Add more detail or try another one."
              : "Those markets are already in the queue.",
        },
      };
    }
    const skipped = result.found - result.created;
    return {
      ok: true,
      value: {
        message: `${result.created} draft${result.created === 1 ? "" : "s"} added to the queue${skipped > 0 ? ` (${skipped} already queued)` : ""}.`,
      },
    };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The AI could not draft markets from that story." };
  }
}

/** Publish an approved draft as a live, all-universities market. */
export async function approveDraft(id: string): Promise<ActionResult<string>> {
  const admin = await assertAdmin();
  if (typeof admin === "string") return { ok: false, error: admin };

  const client = createAdminClient();
  const { data: draft, error: fetchError } = await client
    .from("market_drafts")
    .select("*")
    .eq("id", id)
    .maybeSingle<MarketDraft>();
  if (fetchError) return { ok: false, error: friendlyError(fetchError.message) };
  if (!draft) return { ok: false, error: "That draft no longer exists." };
  if (draft.status !== "pending") return { ok: false, error: "That draft was already reviewed." };

  const closesAt = new Date(draft.closes_at);
  if (!Number.isFinite(closesAt.getTime()) || closesAt.getTime() <= Date.now() + 5 * 60_000) {
    return { ok: false, error: "This draft has expired. Reject it and scan the news again." };
  }

  // Same duplicate guard as the proposer flow.
  const { data: duplicate } = await client
    .from("markets")
    .select("id")
    .eq("school_id", draft.school_id)
    .in("status", ["pending", "open"])
    .ilike("question", draft.question)
    .maybeSingle<{ id: string }>();
  if (duplicate) return { ok: false, error: "A live market with this question already exists." };

  const criteria = `Resolves YES if ${draft.criteria.replace(/\.$/, "")}, as confirmed by ${draft.source}, on or before the closing time (${lagosStamp(closesAt)}, Lagos time). Resolves NO if this has not happened by then.`;

  const { data: market, error: insertError } = await client
    .from("markets")
    .insert({
      school_id: draft.school_id,
      question: draft.question,
      category: draft.category,
      criteria,
      source: draft.source,
      closes_at: closesAt.toISOString(),
      created_by: admin.id,
      engine: "pool",
      status: "open",
      initial_prob: 0.5,
      approved_at: new Date().toISOString(),
      auto_approved: false,
    })
    .select("id")
    .single<{ id: string }>();
  if (insertError) return { ok: false, error: friendlyError(insertError.message) };

  const { error: updateError } = await client
    .from("market_drafts")
    .update({ status: "approved", reviewed_by: admin.id, reviewed_at: new Date().toISOString(), market_id: market.id })
    .eq("id", id);
  if (updateError) return { ok: false, error: friendlyError(updateError.message) };

  revalidatePath("/", "layout");
  after(() => dispatchNotifications().catch(() => undefined));
  return { ok: true, value: "Market is live." };
}

export async function rejectDraft(id: string): Promise<ActionResult<string>> {
  const admin = await assertAdmin();
  if (typeof admin === "string") return { ok: false, error: admin };

  const client = createAdminClient();
  const { error } = await client
    .from("market_drafts")
    .update({ status: "rejected", reviewed_by: admin.id, reviewed_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", "pending");
  if (error) return { ok: false, error: friendlyError(error.message) };
  revalidatePath("/admin");
  return { ok: true, value: "Draft rejected." };
}

/**
 * Used by the "Draft with AI" box on the propose form. Returns form fields only;
 * the proposer still reads and submits them through the normal validation.
 */
export async function draftMarketFields(input: string, categoryHint?: Category): Promise<ActionResult<AiMarketFields>> {
  const viewer = await getViewer();
  if (!viewer) return { ok: false, error: "Please log in first." };
  if (!viewer.profile.can_propose && !viewer.profile.is_admin) {
    return { ok: false, error: "You don't have permission to propose markets." };
  }
  const text = input.trim();
  if (text.length < 8) return { ok: false, error: "Paste a headline or describe the idea first." };
  if (text.length > 800) return { ok: false, error: "Keep the headline or idea under 800 characters." };

  try {
    const { researchTopic } = await import("@/lib/news");
    const stories = await researchTopic(text, 8).catch(() => []);
    const context = stories.length
      ? `${text}\n\nCurrent news found:\n${stories.slice(0, 6).map((s) => `- ${s.title}: ${s.summary.slice(0, 200)} (${s.url})`).join("\n")}`
      : text;
    return { ok: true, value: await draftMarketFromText(context, categoryHint) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "The AI could not draft that market." };
  }
}
