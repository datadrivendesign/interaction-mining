import "server-only";

import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/prisma";
import { presignPutObject } from "@/lib/aws/s3/presign";
import { putJson } from "@/lib/aws/s3/server-internal";
import {
  STEP_FAILED_TWICE,
  claimDecision,
  finalStatus,
  foreignScreenshotKey,
  leaseExpiry,
  progressKey,
  resultKey,
  stepScreenshotKey,
  type CompleteBody,
  type ProgressBody,
} from "./worker-protocol";

/**
 * The worker API's reads and writes. Every state change is one conditional
 * update on one document (updateMany with the state we read as the filter),
 * so two workers, or a worker that lost its lease, cannot both win: the
 * loser's update matches nothing.
 */

export interface ClaimedJob {
  agentRunId: string;
  leaseId: string;
  leaseExpiresAt: string;
  attempt: number;
  targetInput: string;
  description: string;
}

/** How many queued runs one claim looks at before giving up. */
const CLAIM_SCAN = 25;

/** Hands the oldest run this worker can do to it, or null when there is none. */
export async function claimRun(
  worker: { ios: boolean },
  now = new Date(),
): Promise<ClaimedJob | null> {
  const candidates = await prisma.agentRun.findMany({
    where: {
      targetType: "URL",
      OR: [
        { status: "QUEUED" },
        { status: "RUNNING", leaseExpiresAt: { lt: now } },
      ],
    },
    orderBy: { createdAt: "asc" },
    take: CLAIM_SCAN,
    select: {
      id: true,
      status: true,
      targetType: true,
      targetInput: true,
      description: true,
      leaseExpiresAt: true,
      attempts: true,
    },
  });

  for (const run of candidates) {
    const decision = claimDecision(run, now, worker);
    if (decision === "skip") continue;

    // Matches only if nobody changed the run since we read it.
    const unchanged = {
      id: run.id,
      status: run.status,
      attempts: run.attempts,
      ...(run.status === "RUNNING" ? { leaseExpiresAt: { lt: now } } : {}),
    };

    if (decision === "fail") {
      await prisma.agentRun.updateMany({
        where: unchanged,
        data: {
          status: "FAILED",
          error: STEP_FAILED_TWICE,
          leaseExpiresAt: null,
          finishedAt: now,
        },
      });
      continue;
    }

    const leaseId = randomUUID();
    const expires = leaseExpiry(now);
    const { count } = await prisma.agentRun.updateMany({
      where: unchanged,
      data: {
        status: "RUNNING",
        leaseId,
        leaseExpiresAt: expires,
        attempts: { increment: 1 },
        startedAt: now,
        error: null,
      },
    });
    if (count === 1) {
      return {
        agentRunId: run.id,
        leaseId,
        leaseExpiresAt: expires.toISOString(),
        attempt: run.attempts + 1,
        targetInput: run.targetInput,
        description: run.description,
      };
    }
  }
  return null;
}

/** Extends the lease; false when this worker no longer holds the run. */
export async function renewLease(
  agentRunId: string,
  leaseId: string,
  now = new Date(),
): Promise<{ leaseExpiresAt: string } | null> {
  const expires = leaseExpiry(now);
  const { count } = await prisma.agentRun.updateMany({
    where: { id: agentRunId, status: "RUNNING", leaseId },
    data: { leaseExpiresAt: expires },
  });
  return count === 1 ? { leaseExpiresAt: expires.toISOString() } : null;
}

/**
 * Puts the run back in the queue without spending an attempt: the worker
 * could not start it (the lab phone is busy), which is not the run's fault.
 */
export async function releaseRun(
  agentRunId: string,
  leaseId: string,
): Promise<boolean> {
  const { count } = await prisma.agentRun.updateMany({
    where: { id: agentRunId, status: "RUNNING", leaseId },
    data: {
      status: "QUEUED",
      leaseId: null,
      leaseExpiresAt: null,
      startedAt: null,
      attempts: { decrement: 1 },
    },
  });
  return count === 1;
}

async function holdsLease(
  agentRunId: string,
  leaseId: string,
): Promise<boolean> {
  const run = await prisma.agentRun.findFirst({
    where: { id: agentRunId, status: "RUNNING", leaseId },
    select: { id: true },
  });
  return run !== null;
}

/** Presigned PUT links for this run's screenshots, or null without the lease. */
export async function screenshotUploadUrls(
  agentRunId: string,
  leaseId: string,
  screenshots: Array<{ step: number; bytes: number }>,
): Promise<Array<{ step: number; key: string; url: string }> | null> {
  if (!(await holdsLease(agentRunId, leaseId))) return null;
  return Promise.all(
    screenshots.map(async ({ step, bytes }) => {
      const key = stepScreenshotKey(agentRunId, step);
      // Type and size are signed: S3 refuses anything but this PNG.
      const url = await presignPutObject(key, "image/png", bytes);
      return { step, key, url };
    }),
  );
}

/**
 * Stores the steps so far as agent-runs/<id>/progress.json, or false without
 * the lease. The file carries the lease id: if this worker loses the run
 * between the check and the write, the run page ignores the file, because it
 * shows progress only from the run's current lease.
 */
export async function saveProgress(
  agentRunId: string,
  body: ProgressBody,
  now = new Date(),
): Promise<boolean> {
  if (!(await holdsLease(agentRunId, body.leaseId))) return false;
  await putJson(
    progressKey(agentRunId),
    JSON.stringify({
      leaseId: body.leaseId,
      updatedAt: now.toISOString(),
      steps: body.steps,
    }),
  );
  return true;
}

export type CompleteOutcome =
  | { kind: "completed"; status: "COMPLETED" | "FAILED" }
  | { kind: "already"; status: string }
  | { kind: "not_found" }
  | { kind: "lease_lost" }
  | { kind: "bad_key"; key: string };

/**
 * Stores the result and finishes the run. Sending it again with the same
 * lease answers "already", so the worker can retry a completion whose reply
 * it never saw.
 */
export async function completeRun(
  agentRunId: string,
  body: CompleteBody,
  now = new Date(),
): Promise<CompleteOutcome> {
  const run = await prisma.agentRun.findUnique({
    where: { id: agentRunId },
    select: { status: true, leaseId: true },
  });
  if (!run) return { kind: "not_found" };
  if (run.leaseId !== body.leaseId) return { kind: "lease_lost" };
  if (run.status === "COMPLETED" || run.status === "FAILED") {
    return { kind: "already", status: run.status };
  }
  if (run.status !== "RUNNING") return { kind: "lease_lost" };

  const foreign = foreignScreenshotKey(agentRunId, body);
  if (foreign !== null) return { kind: "bad_key", key: foreign };

  // The trace first, then the status: a run that reads COMPLETED always has
  // its result.json.
  if (body.result) {
    await putJson(resultKey(agentRunId), JSON.stringify(body.result));
  }

  const status = finalStatus(body.outcome);
  const { count } = await prisma.agentRun.updateMany({
    where: { id: agentRunId, status: "RUNNING", leaseId: body.leaseId },
    data: {
      status,
      outcome: body.outcome,
      error: body.error ?? null,
      workerTraceDir: body.workerTraceDir ?? null,
      leaseExpiresAt: null,
      finishedAt: now,
    },
  });
  return count === 1 ? { kind: "completed", status } : { kind: "lease_lost" };
}
