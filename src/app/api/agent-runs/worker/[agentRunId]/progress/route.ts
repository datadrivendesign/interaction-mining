// POST /api/agent-runs/worker/<id>/progress
//
// The steps a running run has finished so far (dcc's step records, with the
// key of each screenshot already uploaded through upload-urls), so the run
// page can show them before the run ends. Each call replaces the last;
// stored as agent-runs/<id>/progress.json. 409 means this worker no longer
// holds the run.
import { NextRequest, NextResponse } from "next/server";

import {
  MAX_PROGRESS_BYTES,
  foreignProgressKey,
  progressBodySchema,
} from "@/lib/agent-runs/worker-protocol";
import {
  LEASE_LOST,
  jsonError,
  parseRunId,
  parseWorkerRequest,
  storageMissing,
} from "@/lib/agent-runs/worker-route";
import { saveProgress } from "@/lib/agent-runs/worker-store";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ agentRunId: string }> },
) {
  const parsed = await parseWorkerRequest(
    request,
    progressBodySchema,
    MAX_PROGRESS_BYTES,
  );
  if (!parsed.ok) return parsed.response;
  const id = await parseRunId(params);
  if (!id.ok) return id.response;
  if (foreignProgressKey(id.id, parsed.body) !== null) {
    return jsonError(400, "A screenshot key does not belong to its step.");
  }
  const missing = storageMissing();
  if (missing) return missing;

  try {
    const saved = await saveProgress(id.id, parsed.body);
    return saved
      ? NextResponse.json({ steps: parsed.body.steps.length })
      : jsonError(409, LEASE_LOST);
  } catch (error) {
    console.error(`Agent run ${id.id} progress failed:`, error);
    return jsonError(500, "Progress update failed.");
  }
}
