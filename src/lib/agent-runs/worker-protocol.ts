import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import { isIosTarget } from "../agent-run-target.ts";

/**
 * The rules of the worker API (/api/agent-runs/worker/...), kept free of
 * Prisma and S3 so they can be unit-tested.
 *
 * The dcc-worker on the lab Mac pulls work: it claims a run and gets a lease,
 * renews the lease with heartbeats while dcc runs, uploads screenshots through
 * presigned links, then completes the run. A run whose lease runs out (the
 * worker died, the Mac lost its network) goes to the next claim; a run whose
 * worker stopped MAX_ATTEMPTS times fails instead of looping.
 */

/** How long a claim or heartbeat holds a run. The worker beats every 10 s. */
export const LEASE_MS = 2 * 60 * 1000;
/** Claims a run may use before an expired lease fails it. */
export const MAX_ATTEMPTS = 2;
/** dcc runs at most 12 steps today; this leaves room without being open-ended. */
export const MAX_STEPS = 60;
/** One step's screenshot; iPhone screenshots are about 1-3 MB. */
export const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
/** The completion body: result JSON with keys, never images. */
export const MAX_RESULT_BYTES = 2 * 1024 * 1024;
/** A progress body: the step records so far, never images. */
export const MAX_PROGRESS_BYTES = 1024 * 1024;
/** Longest reason or reflection a progress step may carry. */
export const MAX_STEP_TEXT = 4000;

export const STEP_FAILED_TWICE =
  "The worker stopped before finishing, twice. Start a new run to try again.";

export function leaseExpiry(now: Date): Date {
  return new Date(now.getTime() + LEASE_MS);
}

/** Every object of a run lives under this prefix in the upload bucket. */
export function runPrefix(agentRunId: string): string {
  return `agent-runs/${agentRunId}/`;
}

export function stepScreenshotKey(agentRunId: string, step: number): string {
  return `${runPrefix(agentRunId)}steps/${step}.png`;
}

export function resultKey(agentRunId: string): string {
  return `${runPrefix(agentRunId)}result.json`;
}

/** The steps so far of a running run, rewritten whole on each update. */
export function progressKey(agentRunId: string): string {
  return `${runPrefix(agentRunId)}progress.json`;
}

/** True for exactly the keys stepScreenshotKey makes for this run. */
export function isStepScreenshotKey(agentRunId: string, key: string): boolean {
  const prefix = `${runPrefix(agentRunId)}steps/`;
  if (!key.startsWith(prefix)) return false;
  return /^(0|[1-9][0-9]{0,3})\.png$/.test(key.slice(prefix.length));
}

/** What the claim route reads off a run to decide about it. */
export interface ClaimCandidate {
  status: "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";
  targetType: "PLAY_STORE_APP" | "URL";
  targetInput: string;
  leaseExpiresAt: Date | null;
  attempts: number;
}

/**
 * claim: hand the run to this worker. fail: its lease ran out and it has used
 * its attempts. skip: not for this worker, or not claimable now.
 */
export function claimDecision(
  run: ClaimCandidate,
  now: Date,
  worker: { ios: boolean },
): "claim" | "fail" | "skip" {
  // Android targets are recorded but no worker runs them yet.
  if (run.targetType !== "URL") return "skip";
  if (!worker.ios && isIosTarget(run.targetInput)) return "skip";
  if (run.status === "QUEUED") return "claim";
  if (run.status !== "RUNNING") return "skip";
  if (!run.leaseExpiresAt || run.leaseExpiresAt.getTime() > now.getTime()) {
    return "skip";
  }
  return run.attempts >= MAX_ATTEMPTS ? "fail" : "claim";
}

/**
 * Compares an Authorization header against the worker token in constant time.
 * An unset or short token refuses everything, so a deployment that forgot it
 * is closed rather than open.
 */
export function workerTokenMatches(
  authorization: string | null,
  token: string | undefined,
): boolean {
  if (!token || token.length < 32) return false;
  const match = /^Bearer (.+)$/.exec(authorization ?? "");
  if (!match) return false;
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(match[1]), digest(token));
}

// ---- Request bodies (Zod at the boundary, per AGENTS.md) ----

const leaseIdSchema = z.string().uuid();

export const claimBodySchema = z
  .object({
    /** The worker can drive the lab iPhone (it has a udid set). */
    ios: z.boolean(),
  })
  .strict();

export const leaseBodySchema = z.object({ leaseId: leaseIdSchema }).strict();

export const releaseBodySchema = z
  .object({
    leaseId: leaseIdSchema,
    reason: z.string().max(500),
  })
  .strict();

export const uploadUrlsBodySchema = z
  .object({
    leaseId: leaseIdSchema,
    screenshots: z
      .array(
        z
          .object({
            step: z.number().int().min(0).max(9999),
            bytes: z.number().int().min(1).max(MAX_SCREENSHOT_BYTES),
          })
          .strict(),
      )
      .min(1)
      .max(MAX_STEPS),
  })
  .strict();

/** dcc's verdicts; anything else is the worker's own error. */
export const OUTCOMES = [
  "success",
  "infeasible",
  "needs_help",
  "budget_exhausted",
  "error",
] as const;

const resultStepSchema = z
  .object({
    step: z.number().int().min(0).max(9999),
    screenshotKey: z.string().optional(),
  })
  .passthrough();

const usabilitySchema = z
  .object({
    version: z.number().optional(),
    assessedAt: z.string().optional(),
    model: z.string().nullable().optional(),
    metrics: z.record(z.unknown()),
    judge: z.record(z.unknown()).nullable().optional(),
    error: z.string().optional(),
  })
  .passthrough();

export const completeBodySchema = z
  .object({
    leaseId: leaseIdSchema,
    outcome: z.enum(OUTCOMES),
    error: z.string().max(4000).optional(),
    /** Where the worker kept its copy of the trace. A label only. */
    workerTraceDir: z.string().max(1000).optional(),
    result: z
      .object({
        status: z.string(),
        error: z.string().optional(),
        findings: z.array(z.unknown()).optional(),
        steps: z.array(resultStepSchema).max(MAX_STEPS).optional(),
        usability: usabilitySchema.nullable().optional(),
      })
      .passthrough()
      .optional(),
  })
  .strict();

export type CompleteBody = z.infer<typeof completeBodySchema>;

/**
 * One finished step while the run is still going: the fields of dcc's
 * record.json that the run page shows, and the key of its screenshot once
 * the worker has uploaded it. Strict: any other field is refused.
 */
export const progressStepSchema = z
  .object({
    step: z.number().int().min(0).max(9999),
    reason: z.string().max(MAX_STEP_TEXT).optional(),
    reflection: z.string().max(MAX_STEP_TEXT).optional(),
    action: z.object({ type: z.string().max(100) }).passthrough(),
    latencyMs: z.number().nonnegative().optional(),
    capturedAt: z.string().max(40).optional(),
    screenshotKey: z.string().max(200).optional(),
  })
  .strict();

export type ProgressStep = z.infer<typeof progressStepSchema>;

/** Every step so far; each update replaces the last. */
export const progressBodySchema = z
  .object({
    leaseId: leaseIdSchema,
    steps: z.array(progressStepSchema).max(MAX_STEPS),
  })
  .strict();

export type ProgressBody = z.infer<typeof progressBodySchema>;

/**
 * A screenshot key in a progress body that is not that step's own key for
 * this run, or null when all are. Stricter than a completion: the worker
 * got each key from upload-urls for that very step.
 */
export function foreignProgressKey(
  agentRunId: string,
  body: ProgressBody,
): string | null {
  for (const step of body.steps) {
    if (
      step.screenshotKey !== undefined &&
      step.screenshotKey !== stepScreenshotKey(agentRunId, step.step)
    ) {
      return step.screenshotKey;
    }
  }
  return null;
}

const storedProgressSchema = z.object({
  leaseId: z.string(),
  steps: z.array(progressStepSchema).max(MAX_STEPS),
});

/**
 * The steps to show from a stored progress.json, in step order. Empty when
 * the file is missing or malformed, or when another attempt wrote it: a
 * retried run starts again at step 0 and must not show the stopped attempt.
 */
export function liveSteps(
  stored: unknown,
  currentLeaseId: string | null,
): ProgressStep[] {
  if (!currentLeaseId) return [];
  const parsed = storedProgressSchema.safeParse(stored);
  if (!parsed.success || parsed.data.leaseId !== currentLeaseId) return [];
  return [...parsed.data.steps].sort((a, b) => a.step - b.step);
}

/** The first step key that does not belong to this run, or null. */
export function foreignScreenshotKey(
  agentRunId: string,
  body: CompleteBody,
): string | null {
  for (const step of body.result?.steps ?? []) {
    if (
      step.screenshotKey !== undefined &&
      !isStepScreenshotKey(agentRunId, step.screenshotKey)
    ) {
      return step.screenshotKey;
    }
  }
  return null;
}

/** COMPLETED for a run dcc finished, whatever its verdict; FAILED otherwise. */
export function finalStatus(
  outcome: (typeof OUTCOMES)[number],
): "COMPLETED" | "FAILED" {
  return outcome === "error" ? "FAILED" : "COMPLETED";
}
