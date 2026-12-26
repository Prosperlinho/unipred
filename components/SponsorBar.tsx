"use client";

import { usePathname } from "next/navigation";
import type { SponsorBanner, SponsorPlacement } from "@/lib/types";
import { SponsorCarousel } from "./SponsorCarousel";

function placementFor(pathname: string): SponsorPlacement | null {
  if (pathname === "/") return "home";
  if (pathname === "/markets") return "markets";
  if (pathname.startsWith("/markets/")) return "market_detail";
  if (pathname === "/leaderboard") return "leaderboard";
  if (pathname.startsWith("/wallet")) return "wallet";
  if (pathname.startsWith("/portfolio")) return "portfolio";
  if (pathname === "/login") return "login";
  if (pathname === "/signup") return "signup";
  return null;
}

/** Pinned sponsor bar, shown only on pages the admin enabled in Admin > Sponsors. */
export function SponsorBar({ banners, placements }: { banners: SponsorBanner[]; placements: SponsorPlacement[] }) {
  const pathname = usePathname();
  const place = placementFor(pathname);
  if (banners.length === 0 || !place || !placements.includes(place)) return null;
  return (
    <div className="sticky top-14 z-30 bg-bg/95 px-3 py-2 backdrop-blur sm:px-4" role="region" aria-label="Sponsors">
      <SponsorCarousel banners={banners} compact className="mx-auto max-w-3xl" />
    </div>
  );
}
