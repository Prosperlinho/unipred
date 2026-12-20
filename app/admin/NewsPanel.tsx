"use client";

import { Check, ExternalLink, Loader2, Newspaper, RefreshCw, Sparkles, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { approveDraft, draftStoryMarkets, rejectDraft, researchAndDraft, scanNews } from "@/app/actions/news";
import { inputCls } from "@/components/forms";
import { useUI } from "@/context/UIContext";
import { formatDate } from "@/lib/format";
import type { MarketDraft } from "@/lib/types";

export function NewsPanel({
  drafts,
  aiConfigured,
  feeds,
}: {
  drafts: MarketDraft[];
  aiConfigured: boolean;
  feeds: string[];
}) {
  const { toast } = useUI();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [drafting, startDrafting] = useTransition();
  const [acting, setActing] = useState<string | null>(null);
  const [story, setStory] = useState("");
  const [topic, setTopic] = useState("");
  const [researching, startResearching] = useTransition();

  const scan = () =>
    startTransition(async () => {
      const res = await scanNews();
      if (!res.ok) return toast(res.error, "error");
      toast(res.value.message, "success");
      router.refresh();
    });

  const draftStory = () =>
    startDrafting(async () => {
      const res = await draftStoryMarkets(story);
      if (!res.ok) return toast(res.error, "error");
      toast(res.value.message, "success");
      setStory("");
      router.refresh();
    });

  const research = () =>
    startResearching(async () => {
      const res = await researchAndDraft(topic);
      if (!res.ok) return toast(res.error, "error");
      toast(res.value.message, "success");
      setTopic("");
      router.refresh();
    });

  const review = (id: string, approve: boolean) =>
    startTransition(async () => {
      setActing(id);
      const res = approve ? await approveDraft(id) : await rejectDraft(id);
      setActing(null);
      if (!res.ok) return toast(res.error, "error");
      toast(res.value, "success");
      router.refresh();
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-line bg-card p-4">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-sm font-bold text-white">
            <Sparkles className="size-4 text-brand" /> AI market radar
          </p>
          <p className="mt-1 text-xs text-muted">
            Reads {feeds.length} feeds ({feeds.slice(0, 3).join(", ")}…) and drafts Yes/No markets. Nothing goes live
            until you approve it.
          </p>
        </div>
        <button
          type="button"
          disabled={pending || !aiConfigured}
          onClick={scan}
          className="flex shrink-0 items-center gap-1.5 rounded-xl bg-brand px-4 py-2.5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
        >
          {pending && !acting ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Scan news now
        </button>
      </div>

      <div className="rounded-2xl border border-line bg-card p-4">
        <p className="flex items-center gap-1.5 text-sm font-bold text-white">
          <Sparkles className="size-4 text-brand" /> Tell it what to research
        </p>
        <p className="mt-1 text-xs text-muted">
          Just say the topic — it searches current news itself and drafts markets immediately for your review.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <input
            value={topic}
            onChange={(event) => setTopic(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter" && topic.trim().length >= 3) research(); }}
            maxLength={200}
            disabled={researching || !aiConfigured}
            placeholder="e.g. current NELFUND news and university news"
            className={`${inputCls} min-w-0 flex-1`}
          />
          <button
            type="button"
            disabled={researching || !aiConfigured || topic.trim().length < 3}
            onClick={research}
            className="flex shrink-0 items-center gap-1.5 rounded-xl bg-brand px-4 py-2.5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
          >
            {researching ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />} Research &amp; draft
          </button>
        </div>
      </div>

      <div className="rounded-2xl border border-line bg-card p-4">
        <p className="flex items-center gap-1.5 text-sm font-bold text-white">
          <Sparkles className="size-4 text-brand" /> Draft from one story
        </p>
        <p className="mt-1 text-xs text-muted">
          Paste a headline, a few lines of the story, or an article link. The AI will draft up to 3 Yes/No markets for
          you to review below.
        </p>
        <textarea
          value={story}
          onChange={(event) => setStory(event.target.value)}
          rows={3}
          maxLength={4000}
          disabled={drafting || !aiConfigured}
          placeholder="e.g. NELFUND opens student loan applications for the 2026 session — or https://punchng.com/…"
          className={`${inputCls} mt-3 resize-y`}
        />
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted">{story.trim().length}/4000</span>
          <button
            type="button"
            disabled={drafting || !aiConfigured || story.trim().length < 8}
            onClick={draftStory}
            className="flex shrink-0 items-center gap-1.5 rounded-xl bg-brand px-4 py-2.5 text-sm font-bold text-black transition hover:brightness-110 disabled:opacity-50"
          >
            {drafting ? <Loader2 className="size-4 animate-spin" /> : <Sparkles className="size-4" />} Draft 3 markets
          </button>
        </div>
      </div>

      {!aiConfigured && (
        <p className="rounded-2xl border border-amber-400/30 bg-amber-400/5 p-3 text-sm text-amber-100">
          AI isn&apos;t configured yet. Add <code className="rounded bg-black/30 px-1">AI_API_KEY</code> (and optionally{" "}
          <code className="rounded bg-black/30 px-1">AI_BASE_URL</code> / <code className="rounded bg-black/30 px-1">AI_MODEL</code>) to
          the environment to turn scanning on. Any OpenAI-compatible provider works.
        </p>
      )}

      {drafts.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-line p-6 text-center text-sm text-muted">
          No ideas waiting. Scan the news or paste a story above to fill the queue.
        </p>
      ) : (
        <ul className="space-y-3">
          {drafts.map((draft) => {
            const busy = pending && acting === draft.id;
            const confidence = draft.confidence == null ? null : Math.round(Number(draft.confidence) * 100);
            return (
              <li key={draft.id} className="space-y-3 rounded-2xl border border-line bg-card p-4">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 font-semibold text-brand">
                    <Newspaper className="size-3" /> {draft.feed_name}
                  </span>
                  <span className="text-muted">{draft.category}</span>
                  {confidence !== null && <span className="text-muted">· {confidence}% confident</span>}
                  <span className="text-muted">· closes {formatDate(draft.closes_at)}</span>
                </div>

                {/^https?:\/\//i.test(draft.article_url) ? (
                  <a
                    href={draft.article_url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="block text-sm font-medium text-white/80 hover:text-white hover:underline"
                  >
                    {draft.headline} <ExternalLink className="inline size-3.5" />
                  </a>
                ) : (
                  <p className="block text-sm font-medium text-white/80">{draft.headline}</p>
                )}

                <p className="text-base font-bold text-white">{draft.question}</p>
                <p className="text-sm text-white/80">
                  <span className="font-semibold text-yes">YES</span> if {draft.criteria}.
                </p>
                <p className="text-xs text-muted">
                  Confirmed by {draft.source}
                  {draft.reasoning ? ` · ${draft.reasoning}` : ""}
                </p>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => review(draft.id, true)}
                    className="flex items-center justify-center gap-1.5 rounded-xl bg-yes py-2 text-sm font-bold text-black disabled:opacity-50"
                  >
                    {busy ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Approve &amp; publish
                  </button>
                  <button
                    type="button"
                    disabled={pending}
                    onClick={() => review(draft.id, false)}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-no/50 py-2 text-sm font-bold text-no disabled:opacity-50"
                  >
                    <X className="size-4" /> Reject
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
