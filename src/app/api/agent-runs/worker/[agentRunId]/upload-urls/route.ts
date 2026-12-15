// POST /api/agent-runs/worker/<id>/upload-urls
//
// Presigned PUT links for the run's step screenshots. Each link is bound to
// its key, image/png and the byte size the worker declared.
import { NextRequest, NextResponse } from "next/server";

import { uploadUrlsBodySchema } from "@/lib/agent-runs/worker-protocol";
import {
  LEASE_LOST,
  jsonError,
  parseRunId,
  parseWorkerRequest,
  storageMissing,
} from "@/lib/agent-runs/worker-route";
import { screenshotUploadUrls } from "@/lib/agent-runs/worker-store";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ agentRunId: string }> },
) {
  const parsed = await parseWorkerRequest(request, uploadUrlsBodySchema);
  if (!parsed.ok) return parsed.response;
  const id = await parseRunId(params);
  if (!id.ok) return id.response;
  const missing = storageMissing();
  if (missing) return missing;

  try {
    const uploads = await screenshotUploadUrls(
      id.id,
      parsed.body.leaseId,
      parsed.body.screenshots,
    );
    return uploads
      ? NextResponse.json({ uploads })
      : jsonError(409, LEASE_LOST);
  } catch (error) {
    console.error(`Agent run ${id.id} upload links failed:`, error);
    return jsonError(500, "Could not sign upload links.");
  }
}
