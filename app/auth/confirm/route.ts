import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { safeNext } from "@/lib/origin";
import { createClient } from "@/lib/supabase/server";

/**
 * Landing point for links in Supabase emails (sign-up confirmation, password reset).
 * Handles both the PKCE `code` flow and the `token_hash` flow.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const next = safeNext(searchParams.get("next"));
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;

  const supabase = await createClient();

  const dest = async () => {
    // Google accounts arrive without a UniPred profile. Finish joining first.
    const { data: { user } } = await supabase.auth.getUser();
    if (!user) return next;
    const { data: profile } = await supabase.from("profiles").select("id").eq("id", user.id).maybeSingle();
    return profile ? next : "/onboarding";
  };
  if (tokenHash && type) {
    const { error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    if (!error) return NextResponse.redirect(new URL(await dest(), origin));
  } else if (code) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) return NextResponse.redirect(new URL(await dest(), origin));
    // Opened on a different device/browser: the email is confirmed, but there's no session here.
    return NextResponse.redirect(new URL("/login?confirmed=1", origin));
  }

  return NextResponse.redirect(new URL("/login?link=invalid", origin));
}
