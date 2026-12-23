"use client";

import { AlertCircle, CheckCircle2, Loader2 } from "lucide-react";
import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";

export const inputCls =
  "w-full rounded-xl border border-line bg-card px-3 py-2.5 text-sm text-white placeholder:text-muted focus:border-brand focus:outline-none disabled:opacity-60";

export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-xs font-semibold text-white">
        {label}
      </label>
      {children}
      {hint && <p className="text-[11px] text-muted">{hint}</p>}
    </div>
  );
}

export function SubmitButton({ children, pendingText }: { children: ReactNode; pendingText: string }) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="flex w-full items-center justify-center gap-2 rounded-xl bg-brand py-3 font-bold text-black transition hover:brightness-110 active:scale-[0.99] disabled:opacity-60"
    >
      {pending && <Loader2 className="size-4 animate-spin" />}
      {pending ? pendingText : children}
    </button>
  );
}

export function FormMessage({ error, message }: { error?: string; message?: string }) {
  if (error) {
    return (
      <p className="flex items-start gap-1.5 rounded-xl bg-no/10 px-3 py-2 text-sm text-no" role="alert">
        <AlertCircle className="mt-0.5 size-4 shrink-0" /> {error}
      </p>
    );
  }
  if (message) {
    return (
      <p className="flex items-start gap-1.5 rounded-xl bg-yes/10 px-3 py-2 text-sm text-yes" role="status">
        <CheckCircle2 className="mt-0.5 size-4 shrink-0" /> {message}
      </p>
    );
  }
  return null;
}

export function AuthCard({
  title,
  subtitle,
  wide = false,
  children,
}: {
  title: string;
  subtitle?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`mx-auto w-full px-4 py-8 sm:py-12 ${wide ? "max-w-2xl" : "max-w-md"}`}>
      <div className="rounded-3xl border border-line bg-card/70 shadow-sm">
        <div className="space-y-1.5 p-6 pb-0 sm:p-8 sm:pb-0">
          <h1 className="font-serif text-3xl leading-none tracking-tight text-white">{title}</h1>
          {subtitle && <p className="text-sm text-muted">{subtitle}</p>}
        </div>
        <div className="p-6 sm:p-8">{children}</div>
      </div>
    </div>
  );
}
