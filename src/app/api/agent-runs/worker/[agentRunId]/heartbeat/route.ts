// POST /api/agent-runs/worker/<id>/heartbeat
//
// Extends the worker's lease. 409 means it lost the run: stop working on it.
import { NextRequest, NextResponse } from "next/server";

import { leaseBodySchema } from "@/lib/agent-runs/worker-protocol";
import {
  LEASE_LOST,
  jsonError,
  parseRunId,
  parseWorkerRequest,
} from "@/lib/agent-runs/worker-route";
import { renewLease } from "@/lib/agent-runs/worker-store";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ agentRunId: string }> },
) {
  const parsed = await parseWorkerRequest(request, leaseBodySchema);
  if (!parsed.ok) return parsed.response;
  const id = await parseRunId(params);
  if (!id.ok) return id.response;

  try {
    const lease = await renewLease(id.id, parsed.body.leaseId);
    return lease ? NextResponse.json(lease) : jsonError(409, LEASE_LOST);
  } catch (error) {
    console.error(`Agent run ${id.id} heartbeat failed:`, error);
    return jsonError(500, "Heartbeat failed.");
  }
}
