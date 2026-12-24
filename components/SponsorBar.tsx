"use client";

import { usePathname } from "next/navigation";
import type { SponsorBanner } from "@/lib/types";
import { SponsorCarousel } from "./SponsorCarousel";

/** Pinned sponsor bar. Hidden on login and signup so auth pages stay clean. */
export function SponsorBar({ banners }: { banners: SponsorBanner[] }) {
  const pathname = usePathname();
  if (banners.length === 0 || pathname === "/login" || pathname === "/signup") return null;
  return (
    <div className="sticky top-14 z-30 bg-bg/95 px-3 py-2 backdrop-blur sm:px-4" role="region" aria-label="Sponsors">
      <SponsorCarousel banners={banners} compact className="mx-auto max-w-3xl" />
    </div>
  );
}
