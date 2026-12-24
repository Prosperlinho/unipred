"use client";

import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import Link from "next/link";
import { useActionState, useRef, useState } from "react";
import { signUp } from "@/app/actions/auth";
import { FormMessage, SubmitButton } from "@/components/forms";
import { PasswordInput } from "@/components/PasswordInput";
import { SchoolCombobox } from "@/components/SchoolCombobox";
import { GoogleButton } from "@/components/GoogleButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import type { FormState, School } from "@/lib/types";

const STEPS = [
  { title: "Your name", text: "Name and username together." },
  { title: "Your account", text: "Email and password together." },
  { title: "Almost done", text: "University and date of birth." },
];

function FormField({ label, htmlFor, hint, children }: { label: string; htmlFor: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {hint && <p className="text-xs text-muted">{hint}</p>}
    </div>
  );
}

export function SignupForm({ schools, maxDob }: { schools: School[]; maxDob: string }) {
  const [state, action] = useActionState<FormState, FormData>(signUp, {});
  const [school, setSchool] = useState("");
  const [step, setStep] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  const v = state.values ?? {};

  if (state.message) {
    return (
      <div className="space-y-4">
        <FormMessage message={state.message} />
        <p className="text-sm text-muted">
          Didn&apos;t get it? Check spam, or{" "}
          <Link href="/login" className="font-semibold text-brand hover:underline">go to log in</Link>.
        </p>
      </div>
    );
  }

  function next() {
    const section = formRef.current?.querySelector<HTMLElement>(`[data-step="${step}"]`);
    const fields = section?.querySelectorAll<HTMLInputElement>("input[required]");
    for (const field of fields ?? []) {
      if (!field.checkValidity()) {
        field.reportValidity();
        field.focus();
        return;
      }
    }
    if (step === 2 && !school) return;
    setStep((s) => Math.min(2, s + 1));
  }

  return (
    <form ref={formRef} action={action} className="space-y-6">
      <GoogleButton next="/onboarding" />
      <div className="space-y-3" aria-label={`Step ${step + 1} of 3`}>
        <div className="flex items-center justify-between gap-3 text-xs font-semibold">
          <span className="text-brand">Step {step + 1} of 3</span>
          <span className="text-muted">{STEPS[step].title}</span>
        </div>
        <Progress value={((step + 1) / 3) * 100} />
        <ol className="grid grid-cols-3 gap-2">
          {STEPS.map((item, index) => (
            <li key={item.title} className={`flex items-center gap-1.5 text-[11px] font-semibold sm:text-xs ${index <= step ? "text-white" : "text-muted"}`}>
              <span className={`flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] ${index < step ? "border-brand bg-brand text-black" : index === step ? "border-brand text-brand" : "border-line"}`}>
                {index < step ? <Check className="size-3" /> : index + 1}
              </span>
              <span className="truncate">{item.title}</span>
            </li>
          ))}
        </ol>
        <p className="text-sm text-muted">{STEPS[step].text}</p>
      </div>

      <section data-step="0" className={step === 0 ? "grid gap-5 sm:grid-cols-2" : "hidden"}>
        <FormField label="Full name" htmlFor="full_name" hint="Use the name on your bank account. It cannot be changed.">
          <Input id="full_name" name="full_name" autoComplete="name" maxLength={80} required defaultValue={v.full_name} placeholder="Adebayo John Oluwaseun" />
        </FormField>
        <FormField label="Username" htmlFor="username" hint="Shown on comments and your cards.">
          <Input id="username" name="username" autoComplete="username" defaultValue={v.username} pattern="[A-Za-z0-9_]{3,20}" title="3 to 20 letters, numbers or underscores" required placeholder="digitaldealer" />
        </FormField>
      </section>

      <section data-step="1" className={step === 1 ? "grid gap-5 sm:grid-cols-2" : "hidden"}>
        <FormField label="Email" htmlFor="email">
          <Input id="email" name="email" type="email" autoComplete="email" defaultValue={v.email} required placeholder="you@example.com" />
        </FormField>
        <FormField label="Password" htmlFor="password" hint="At least 8 characters.">
          <PasswordInput id="password" name="password" autoComplete="new-password" minLength={8} required />
        </FormField>
      </section>

      <section data-step="2" className={step === 2 ? "space-y-5" : "hidden"}>
        <div className="grid gap-5 sm:grid-cols-2">
          <FormField label="Your university" htmlFor="school_id" hint="Your feed opens on your school.">
            <SchoolCombobox id="school_id" name="school_id" schools={schools} value={school} onChange={setSchool} />
          </FormField>
          <FormField label="Date of birth" htmlFor="date_of_birth" hint="You must be 18 or older.">
            <Input id="date_of_birth" name="date_of_birth" type="date" max={maxDob} defaultValue={v.date_of_birth} required className="[color-scheme:dark]" />
          </FormField>
        </div>
        <label className="flex items-start gap-3 rounded-2xl border border-line p-4 text-sm text-muted">
          <input name="terms" type="checkbox" required className="mt-0.5 size-4 shrink-0 accent-[var(--color-brand)]" />
          <span>
            I confirm I am 18 or older and accept UniPred&apos;s{" "}
            <Link href="/terms" target="_blank" className="text-brand underline">Terms</Link>,{" "}
            <Link href="/rules" target="_blank" className="text-brand underline">House Rules</Link> and{" "}
            <Link href="/privacy" target="_blank" className="text-brand underline">Privacy Policy</Link>.
          </span>
        </label>
      </section>

      <FormMessage error={state.error} />

      <div className="flex gap-3">
        {step > 0 && (
          <Button type="button" variant="outline" onClick={() => setStep((s) => s - 1)} className="shrink-0">
            <ArrowLeft className="size-4" /> Back
          </Button>
        )}
        {step < 2 ? (
          <Button type="button" onClick={next} className="flex-1">
            Continue <ArrowRight className="size-4" />
          </Button>
        ) : (
          <div className="flex-1"><SubmitButton pendingText="Creating account...">Create account</SubmitButton></div>
        )}
      </div>

      <p className="text-center text-sm text-muted">
        Already have an account?{" "}
        <Link href="/login" className="font-semibold text-brand hover:underline">Log in</Link>
      </p>
    </form>
  );
}
