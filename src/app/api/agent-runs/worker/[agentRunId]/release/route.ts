// POST /api/agent-runs/worker/<id>/release
//
// The worker could not start the run (the lab phone is busy): back to the
// queue, without spending one of its attempts.
import { NextRequest, NextResponse } from "next/server";

import { releaseBodySchema } from "@/lib/agent-runs/worker-protocol";
import {
  LEASE_LOST,
  jsonError,
  parseRunId,
  parseWorkerRequest,
} from "@/lib/agent-runs/worker-route";
import { releaseRun } from "@/lib/agent-runs/worker-store";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ agentRunId: string }> },
) {
  const parsed = await parseWorkerRequest(request, releaseBodySchema);
  if (!parsed.ok) return parsed.response;
  const id = await parseRunId(params);
  if (!id.ok) return id.response;

  try {
    const released = await releaseRun(id.id, parsed.body.leaseId);
    if (!released) return jsonError(409, LEASE_LOST);
    console.info(`Agent run ${id.id} released: ${parsed.body.reason}`);
    return NextResponse.json({ status: "QUEUED" });
  } catch (error) {
    console.error(`Agent run ${id.id} release failed:`, error);
    return jsonError(500, "Release failed.");
  }
}
