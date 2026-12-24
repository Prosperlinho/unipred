import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthCard, Field, SubmitButton, inputCls } from "@/components/forms";
import { getViewer } from "@/lib/auth";
import { getActiveSchools } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import { completeOnboarding } from "./actions";

export const metadata: Metadata = { title: "Finish joining · UniPred" };

export default async function OnboardingPage() {
  if (await getViewer()) redirect("/");
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/onboarding");
  const schools = await getActiveSchools();
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - 18);
  const maxDob = cutoff.toISOString().slice(0, 10);
  const meta = user.user_metadata ?? {};

  return (
    <AuthCard wide title="Almost in" subtitle="One short step. Pick your username and university, then your testnet USDC welcome bonus lands.">
      <form action={completeOnboarding} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Full name" htmlFor="full_name">
            <input id="full_name" name="full_name" required maxLength={80} defaultValue={meta.full_name ?? meta.name ?? ""} className={inputCls} />
          </Field>
          <Field label="Username" htmlFor="username">
            <input id="username" name="username" required pattern="[A-Za-z0-9_]{3,20}" title="3 to 20 letters, numbers or underscores" className={inputCls} />
          </Field>
          <Field label="University" htmlFor="school_id">
            <select id="school_id" name="school_id" required className={inputCls} defaultValue="">
              <option value="" disabled>Choose your university</option>
              {schools.map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Date of birth" htmlFor="date_of_birth">
            <input id="date_of_birth" name="date_of_birth" type="date" required max={maxDob} className={inputCls} />
          </Field>
        </div>
        <label className="flex items-start gap-2 text-sm text-muted">
          <input type="checkbox" name="terms" required className="mt-1" />
          I am 18 or older and I accept the UniPred terms.
        </label>
        <SubmitButton pendingText="Creating your account...">Finish and enter UniPred</SubmitButton>
      </form>
    </AuthCard>
  );
}
