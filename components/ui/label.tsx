import type { LabelHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

// shadcn/ui Label pattern.
export function Label({ className, ...props }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label className={cn("text-sm font-semibold leading-none text-white", className)} {...props} />;
}
