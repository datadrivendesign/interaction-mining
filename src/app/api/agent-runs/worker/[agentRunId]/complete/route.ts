// POST /api/agent-runs/worker/<id>/complete
//
// The worker's result: dcc's verdict and the trace (step screenshots already
// uploaded, referenced by key). Stored as agent-runs/<id>/result.json, then
// the run is finished. Safe to repeat with the same lease.
import { NextRequest, NextResponse } from "next/server";

import {
  MAX_RESULT_BYTES,
  completeBodySchema,
} from "@/lib/agent-runs/worker-protocol";
import {
  LEASE_LOST,
  jsonError,
  parseRunId,
  parseWorkerRequest,
  storageMissing,
} from "@/lib/agent-runs/worker-route";
import { completeRun } from "@/lib/agent-runs/worker-store";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ agentRunId: string }> },
) {
  const parsed = await parseWorkerRequest(
    request,
    completeBodySchema,
    MAX_RESULT_BYTES,
  );
  if (!parsed.ok) return parsed.response;
  const id = await parseRunId(params);
  if (!id.ok) return id.response;
  if (parsed.body.result) {
    const missing = storageMissing();
    if (missing) return missing;
  }

  try {
    const outcome = await completeRun(id.id, parsed.body);
    switch (outcome.kind) {
      case "completed":
        return NextResponse.json({ status: outcome.status });
      case "already":
        return NextResponse.json({ status: outcome.status, repeated: true });
      case "not_found":
        return jsonError(404, "Run not found.");
      case "lease_lost":
        return jsonError(409, LEASE_LOST);
      case "bad_key":
        return jsonError(400, "A screenshot key does not belong to this run.");
    }
  } catch (error) {
    console.error(`Agent run ${id.id} completion failed:`, error);
    return jsonError(500, "Completion failed.");
  }
}
