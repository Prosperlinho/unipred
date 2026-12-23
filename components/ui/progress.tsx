import { cn } from "@/lib/utils";

// shadcn/ui Progress pattern.
export function Progress({ value, className }: { value: number; className?: string }) {
  const pct = Math.min(100, Math.max(0, value));
  return (
    <div role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} className={cn("h-2 w-full overflow-hidden rounded-full bg-line", className)}>
      <div className="h-full rounded-full bg-brand transition-all duration-300" style={{ width: `${pct}%` }} />
    </div>
  );
}
