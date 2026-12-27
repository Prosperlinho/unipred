import { NextResponse } from "next/server";
import { runResearch, subnetStatus, type ResearchMode } from "@/lib/bittensor";

export const dynamic = "force-dynamic";

/** GET /api/bittensor?q=...&mode=draft|verify|explain */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 300);
  if (!q) {
    return NextResponse.json({ status: subnetStatus(), error: "Pass ?q= your topic" }, { status: 400 });
  }
  const raw = url.searchParams.get("mode");
  const mode: ResearchMode = raw === "verify" || raw === "explain" ? raw : "draft";
  const result = await runResearch(mode, q);
  return NextResponse.json(result);
}
