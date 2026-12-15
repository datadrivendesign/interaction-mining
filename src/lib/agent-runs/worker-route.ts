import "server-only";

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { z } from "zod";

import { agentRunsEnabled } from "@/lib/auth/lab-access";
import { objectIdSchema } from "@/lib/aws/s3/upload-purpose";
import { workerTokenMatches } from "./worker-protocol";

/** Bodies other than a completion are a few hundred bytes. */
export const SMALL_BODY_BYTES = 16 * 1024;

export function jsonError(status: number, message: string): NextResponse {
  return NextResponse.json({ error: message }, { status });
}

type Parsed<T> = { ok: true; body: T } | { ok: false; response: NextResponse };

/**
 * The checks every worker route makes, in order: the deployment has agent
 * runs on (404 otherwise, as if the API were absent), the bearer token
 * (401), the body's size (413) and shape (400). Nothing here logs the token
 * or the body.
 */
export async function parseWorkerRequest<T>(
  request: NextRequest,
  schema: z.ZodType<T>,
  maxBytes = SMALL_BODY_BYTES,
): Promise<Parsed<T>> {
  if (!agentRunsEnabled(process.env.NEXT_PUBLIC_AGENT_RUNS)) {
    return { ok: false, response: jsonError(404, "Not found.") };
  }
  if (
    !workerTokenMatches(
      request.headers.get("authorization"),
      process.env.AGENT_RUNS_WORKER_TOKEN,
    )
  ) {
    return { ok: false, response: jsonError(401, "Unauthorized.") };
  }

  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) {
    return { ok: false, response: jsonError(413, "Body too large.") };
  }
  const text = await request.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    return { ok: false, response: jsonError(413, "Body too large.") };
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return { ok: false, response: jsonError(400, "Body is not JSON.") };
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const where = parsed.error.issues[0]?.path.join(".") || "body";
    return { ok: false, response: jsonError(400, `Invalid ${where}.`) };
  }
  return { ok: true, body: parsed.data };
}

/** The run id from the route, checked before it reaches Prisma. */
export async function parseRunId(
  params: Promise<{ agentRunId: string }>,
): Promise<{ ok: true; id: string } | { ok: false; response: NextResponse }> {
  const { agentRunId } = await params;
  const parsed = objectIdSchema.safeParse(agentRunId);
  return parsed.success
    ? { ok: true, id: parsed.data }
    : { ok: false, response: jsonError(400, "Invalid run id.") };
}

/** Upload links and results need the bucket; say so instead of failing later. */
export function storageMissing(): NextResponse | null {
  return process.env._AWS_UPLOAD_BUCKET
    ? null
    : jsonError(503, "Storage is not configured on this deployment.");
}

export const LEASE_LOST =
  "This worker no longer holds the run (its lease ran out or it was reclaimed).";
