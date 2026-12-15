// POST /api/agent-runs/worker/claim
//
// The dcc-worker asks for its next run. 200 with the job and a lease, or 204
// when there is nothing it can run.
import { NextRequest, NextResponse } from "next/server";

import { claimBodySchema } from "@/lib/agent-runs/worker-protocol";
import { parseWorkerRequest, jsonError } from "@/lib/agent-runs/worker-route";
import { claimRun } from "@/lib/agent-runs/worker-store";

export async function POST(request: NextRequest) {
  const parsed = await parseWorkerRequest(request, claimBodySchema);
  if (!parsed.ok) return parsed.response;

  try {
    const job = await claimRun(parsed.body);
    if (!job) return new NextResponse(null, { status: 204 });
    return NextResponse.json(job);
  } catch (error) {
    console.error("Agent run claim failed:", error);
    return jsonError(500, "Claim failed.");
  }
}
