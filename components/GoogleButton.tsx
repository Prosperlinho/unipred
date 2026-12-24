"use client";

import { useState } from "react";
import { createBrowserClient } from "@supabase/ssr";

/**
 * Google sign-in. Needs the Google provider enabled in Supabase
 * (Authentication, Providers, Google) with the redirect URL
 * https://unipred.site/auth/confirm. Email login stays as fallback.
 */
export function GoogleButton({ next = "/" }: { next?: string }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      const supabase = createBrowserClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "",
      );
      const { error } = await supabase.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: `${window.location.origin}/auth/confirm?next=${encodeURIComponent(next)}` },
      });
      if (error) throw error;
    } catch {
      setBusy(false);
      setError("Google sign-in is not switched on yet. Use email below for now.");
    }
  }

  return (
    <div className="space-y-2">
      <button
        type="button"
        onClick={go}
        disabled={busy}
        className="flex w-full items-center justify-center gap-2 rounded-xl border border-line bg-white py-3 font-bold text-black transition hover:brightness-95 disabled:opacity-60"
      >
        <span aria-hidden className="font-black">G</span>
        {busy ? "Opening Google..." : "Continue with Google"}
      </button>
      {error && <p className="text-center text-xs text-amber-300">{error}</p>}
      <div className="flex items-center gap-3 text-[11px] uppercase tracking-wide text-muted">
        <span className="h-px flex-1 bg-line" /> or with email <span className="h-px flex-1 bg-line" />
      </div>
    </div>
  );
}
