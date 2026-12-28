import { NextResponse } from "next/server";
import { fetchTaoswapProof, runResearch, subnetStatus, type ResearchMode } from "@/lib/bittensor";

export const dynamic = "force-dynamic";

/**
 * GET /api/bittensor
 *   Live Taoswap SN64 proof plus configured-service status.
 * GET /api/bittensor?q=...&mode=draft|verify|explain
 *   Research result. `fallback: true` means the written answer is local
 *   fallback; Taoswap live data never counts as Chutes inference.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 300);
  if (!q) {
    try {
      const taoswap = await fetchTaoswapProof();
      return NextResponse.json({
        status: subnetStatus(),
        taoswap,
        usage: "Pass ?q= your topic&mode=draft|verify|explain for research",
      });
    } catch (e) {
      return NextResponse.json(
        {
          status: subnetStatus(),
          taoswap: null,
          error: `Taoswap live SN64 data unavailable: ${e instanceof Error ? e.message : String(e)}`,
          usage: "Pass ?q= your topic&mode=draft|verify|explain for research",
        },
        { status: 502 },
      );
    }
  }
  const raw = url.searchParams.get("mode");
  const mode: ResearchMode = raw === "verify" || raw === "explain" ? raw : "draft";
  const result = await runResearch(mode, q);
  return NextResponse.json(result);
}
