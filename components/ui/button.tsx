import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

// shadcn/ui Button pattern, styled with UniPred tokens. No extra dependency.
export function Button({ className, variant = "default", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "default" | "outline" | "ghost" }) {
  return (
    <button
      className={cn(
        "inline-flex h-11 items-center justify-center gap-2 whitespace-nowrap rounded-xl px-5 text-sm font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/60 disabled:pointer-events-none disabled:opacity-50",
        variant === "default" && "bg-brand text-black hover:brightness-110 active:scale-[0.99]",
        variant === "outline" && "border border-line bg-transparent text-white hover:bg-card-2",
        variant === "ghost" && "text-muted hover:bg-card-2 hover:text-white",
        className,
      )}
      {...props}
    />
  );
}
