import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

// shadcn/ui Input pattern, styled with UniPred tokens.
export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "flex h-11 w-full rounded-xl border border-line bg-card px-3.5 py-2 text-sm text-white placeholder:text-muted focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/25 disabled:opacity-60",
        className,
      )}
      {...props}
    />
  );
}
