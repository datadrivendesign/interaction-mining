"use server";

import { Prisma } from "@prisma/client";
import { isValidObjectId } from "mongoose";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { Platform } from "@/lib/utils";
import { TargetKind, isIosTarget, isWebsiteUrl } from "@/lib/agent-run-target";
import {
  deleteKeys,
  generateSignedCloudFrontURL,
  getJson,
  listKeys,
} from "@/lib/aws/s3/server-internal";
import {
  isStepScreenshotKey,
  liveSteps,
  progressKey,
  resultKey,
  runPrefix,
} from "@/lib/agent-runs/worker-protocol";
import {
  AGENT_RUN_LIST_LIMIT,
  DELETABLE_STATUSES,
  isDeletable,
} from "@/lib/agent-runs/list";
import {
  STOPPED_OUTCOME,
  isStoppable,
  isStopped,
  stopReason,
} from "@/lib/agent-runs/stop";
import { objectIdSchema } from "@/lib/aws/s3/upload-purpose";
import { ActionPayload } from "./types";
import { auth, requireAuth } from "../auth/auth";
import { isAdmin, isLabMember, roleDenied } from "@/lib/auth/roles";
import { checkIfAppExists, saveApp } from "./app";
import { getAndroidApp } from "./store-scraper";

/**
 * Whether the signed-in user may use agent runs, for the navbar link. Only
 * the yes/no leaves the server, never the allowlist. Signed out, or any
 * failure, is false; the pages and actions still check on their own.
 */
export async function canUseAgentRuns(): Promise<boolean> {
  try {
    return isLabMember(await auth());
  } catch {
    return false;
  }
}

export type AgentRun = Prisma.AgentRunGetPayload<{
  include: { app: true };
}>;

export interface AgentRunStepAction {
  type: string;
  text?: string;
  target?: {
    by?: string;
    index?: number;
    selector?: string;
    point?: [number, number];
    [key: string]: unknown;
  };
  direction?: string;
  deltaX?: number;
  deltaY?: number;
  status?: string;
  reason?: string;
  [key: string]: unknown;
}

export interface AgentRunStep {
  step: number;
  reason?: string;
  reflection?: string;
  action: AgentRunStepAction;
  latencyMs?: number;
  capturedAt?: string;
  screenshotUrl?: string | null;
}

/** One design problem the usability judge reported, tagged with a Nielsen heuristic. */
export interface AgentRunUsabilityIssue {
  step?: number | null;
  heuristic?: string;
  heuristicLabel?: string;
  /** Nielsen severity: 0 not a problem … 4 catastrophic. */
  severity?: number;
  problem?: string;
  fix?: string;
}

export interface AgentRunUsabilityObstacle {
  step?: number | null;
  kind?: string;
  description?: string;
}

/** The vision model's reading of the run (null when the judge did not run). */
export interface AgentRunUsabilityJudge {
  taskCompleted?: "yes" | "partial" | "no" | null;
  completionRationale?: string;
  /** Single Ease Question, 1 (very difficult) … 7 (very easy). */
  easeOfUse?: number | null;
  easeRationale?: string;
  minimumScreens?: number | null;
  minimumSteps?: number | null;
  obstacles?: AgentRunUsabilityObstacle[];
  issues?: AgentRunUsabilityIssue[];
  strengths?: string[];
  summary?: string;
}

/** Deterministic numbers read off the trace by dcc-worker. */
export interface AgentRunUsabilityMetrics {
  outcome: string;
  completed: boolean;
  claimedStatus?: string | null;
  claimReason?: string | null;
  stepCount: number;
  actionCount: number;
  durationMs: number;
  thinkMs: number;
  screensVisited: number;
  distinctScreens: number;
  deadActions: number;
  repeatedActions: number;
  backtracks: number;
  /** Steps that returned to the screen of two steps earlier (A→B→A). */
  backAndForth?: number;
  /** Present when the run went back and forth between the same screens three
   *  or more times: the agent re-trying a tap that keeps landing elsewhere. */
  loop?: {
    firstStep: number;
    lastStep: number;
    count: number;
    actions: string[];
  } | null;
  executionFailures: number;
  findingsCount: number;
  helpRequested: boolean;
  minimumScreens?: number | null;
  minimumSteps?: number | null;
  excessSteps?: number | null;
  /** Smith's lostness; under 0.4 reads as not lost, over 0.5 as lost. */
  lostness?: number | null;
}

export interface AgentRunUsability {
  version: number;
  assessedAt?: string;
  model?: string | null;
  metrics: AgentRunUsabilityMetrics;
  judge: AgentRunUsabilityJudge | null;
  error?: string;
}

export interface AgentRunTraceData {
  status: string;
  steps: AgentRunStep[];
  findings?: string[];
  apps?: Array<{ locator: string }>;
  error?: string | null;
  usability?: AgentRunUsability | null;
}

/**
 * Accepts a usability object only when it carries the metrics block the
 * viewer depends on; anything else (older traces, partial writes) reads as
 * "no assessment".
 */
function coerceUsability(value: unknown): AgentRunUsability | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<AgentRunUsability>;
  if (!candidate.metrics || typeof candidate.metrics !== "object") return null;
  return {
    version: typeof candidate.version === "number" ? candidate.version : 1,
    assessedAt:
      typeof candidate.assessedAt === "string"
        ? candidate.assessedAt
        : undefined,
    model: typeof candidate.model === "string" ? candidate.model : null,
    metrics: candidate.metrics,
    judge:
      candidate.judge && typeof candidate.judge === "object"
        ? candidate.judge
        : null,
    ...(typeof candidate.error === "string" ? { error: candidate.error } : {}),
  };
}

export interface AgentRunTraceResult {
  agentRun: AgentRun;
  trace: AgentRunTraceData | null;
}

const CreateAgentRunInputSchema = z.object({
  targetInput: z.string().trim().min(1).max(2048),
  description: z.string().trim().min(1).max(200),
  // How to read targetInput. Omitted keeps the original behaviour: a Play
  // Store link or package name becomes an Android app, anything else a URL.
  targetKind: z
    .enum([TargetKind.WEBSITE, TargetKind.ANDROID, TargetKind.IOS])
    .optional(),
});

/**
 * Best-effort parse of a Play Store URL or bare package name.
 * Mirrors the parsing already used in capture/new/components/add-app-form.tsx.
 */
function parsePlayStorePackageName(input: string): string | null {
  try {
    const url = new URL(input);
    if (!/(^|\.)play\.google\.com$/.test(url.hostname)) {
      return null;
    }
    return url.searchParams.get("id")?.trim() || null;
  } catch {
    // not a URL — treat as a bare package name if it looks like one
    // (reverse-domain style, e.g. com.whatsapp)
    return /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(input)
      ? input
      : null;
  }
}

/**
 * Queues a new agent run; the dcc-worker on the lab Mac claims it through the
 * worker API. An Android target resolves
 * to a Play Store App row; a website or an iOS app (bundle id or App Store
 * link) is stored as a URL-type row and run by the worker, which tells the
 * two apart from the input itself.
 * @param targetInput Raw pasted input: a Play Store URL/package name, a
 *   website URL, or an iOS bundle id / App Store link.
 * @param description Task description for dcc to perform.
 * @param targetKind How to read targetInput; omitted = auto-detect (Play
 *   Store app, else URL).
 * @returns ActionPayload of the created agent run.
 */
export async function createAgentRun({
  targetInput,
  description,
  targetKind,
}: {
  targetInput: string;
  description: string;
  targetKind?: TargetKind;
}): Promise<ActionPayload<{ agentRunId: string }>> {
  const parsedInput = CreateAgentRunInputSchema.safeParse({
    targetInput,
    description,
    targetKind,
  });
  if (!parsedInput.success) {
    return { ok: false, message: "Invalid agent run input.", data: null };
  }
  const input = parsedInput.data;

  const session = await requireAuth();
  if (!session || !session.user || !session.user.id) {
    return { ok: false, message: "User not authenticated.", data: null };
  }
  if (!isLabMember(session)) {
    return roleDenied("Agent runs are open to lab members only.");
  }

  try {
    const kind = input.targetKind;
    // A task that is itself an app id or a link is the two fields swapped
    // (a lab run was sent off to look for "com.greenmountain.birds" inside
    // Al Jazeera, 2026-12-03). The agent needs a sentence about what to do.
    const task = input.description.trim();
    if (
      isIosTarget(task) ||
      isWebsiteUrl(task) ||
      parsePlayStorePackageName(task)
    ) {
      return {
        ok: false,
        message:
          "The task looks like an app id or a link. Put the app or site in the Target field, and describe what the agent should do in the task.",
        data: null,
      };
    }
    if (kind === TargetKind.IOS && !isIosTarget(input.targetInput)) {
      return {
        ok: false,
        message:
          "Enter an iOS bundle id (e.g. com.spotify.client) or an App Store link.",
        data: null,
      };
    }
    if (kind === TargetKind.WEBSITE && !isWebsiteUrl(input.targetInput)) {
      return {
        ok: false,
        message: "Enter a full website URL, starting with http:// or https://.",
        data: null,
      };
    }

    // Only an Android (or auto-detected) target is looked up on the Play
    // Store: an iOS bundle id has the same reverse-DNS shape as a package
    // name and must not be mistaken for one.
    const packageName =
      kind === undefined || kind === TargetKind.ANDROID
        ? parsePlayStorePackageName(input.targetInput)
        : null;

    let appId: string | null = null;
    if (packageName) {
      const existing = await checkIfAppExists(packageName, Platform.ANDROID);
      if (existing) {
        appId = existing.id;
      } else {
        const fetched = await getAndroidApp({ appId: packageName });
        if (fetched.ok && fetched.data) {
          const saved = await saveApp(fetched.data as Prisma.AppCreateInput);
          if (saved.ok && saved.data) {
            appId = saved.data.id;
          }
        }
      }
    }

    if (kind === TargetKind.ANDROID && !appId) {
      return {
        ok: false,
        message:
          "Could not find that app on the Play Store. Check the link or package name.",
        data: null,
      };
    }

    const agentRun = await prisma.agentRun.create({
      data: {
        user: { connect: { id: session.user.id } },
        targetType: appId ? "PLAY_STORE_APP" : "URL",
        targetInput: input.targetInput,
        ...(appId ? { app: { connect: { id: appId } } } : {}),
        description: input.description,
      },
    });

    return {
      ok: true,
      message: "Agent run created.",
      data: { agentRunId: agentRun.id },
    };
  } catch (error) {
    console.error("Error creating agent run:", error);
    return {
      ok: false,
      message: "Failed to create agent run.",
      data: null,
    };
  }
}

/**
 * Fetches a user's agent runs, most recent first.
 * @param userId Id of the user to fetch agent runs for.
 * @returns ActionPayload of list of agent runs.
 */
export async function getAgentRunsForUser(
  userId: string,
): Promise<ActionPayload<AgentRun[]>> {
  const session = await requireAuth();
  if (!session || !session.user || !session.user.id) {
    return { ok: false, message: "User not authenticated.", data: null };
  }
  if (!isLabMember(session)) {
    return roleDenied();
  }
  if (session.user.id !== userId) {
    return { ok: false, message: "User not authorized.", data: null };
  }

  try {
    const agentRuns = await prisma.agentRun.findMany({
      where: { userId },
      include: { app: true },
      orderBy: { id: "desc" },
      // The newest runs only: the dashboard says so when the limit is hit.
      take: AGENT_RUN_LIST_LIMIT,
    });
    return {
      ok: true,
      message: "Agent runs found.",
      data: agentRuns,
    };
  } catch (error) {
    console.error("Error fetching agent runs:", error);
    return {
      ok: false,
      message: "Failed to fetch agent runs.",
      data: null,
    };
  }
}

/**
 * The link the page loads a step's screenshot from: a signed CloudFront URL
 * (2 hours), or the MinIO object locally. Only keys under this run's prefix
 * are signed, whatever result.json says.
 */
async function screenshotUrl(
  agentRunId: string,
  key: unknown,
): Promise<string | null> {
  if (typeof key !== "string" || !isStepScreenshotKey(agentRunId, key)) {
    return null;
  }
  if (process.env.USE_MINIO_STORE === "true") {
    return `${process.env.MINIO_ENDPOINT}/${process.env._AWS_UPLOAD_BUCKET}/${key}`;
  }
  const signed = await generateSignedCloudFrontURL(key);
  return signed.ok ? signed.data.signedUrl : null;
}

/**
 * Reads the run's result.json from the upload bucket; null when there is
 * none yet (queued, running, or failed before a result).
 */
async function loadTraceFromS3(
  agentRunId: string,
): Promise<AgentRunTraceData | null> {
  if (!process.env._AWS_UPLOAD_BUCKET) return null;

  let data: Record<string, unknown>;
  try {
    const json = await getJson(resultKey(agentRunId));
    if (!json || typeof json !== "object") return null;
    data = json as Record<string, unknown>;
  } catch {
    return null;
  }

  const rawSteps = Array.isArray(data.steps) ? data.steps : [];
  const steps = await Promise.all(
    rawSteps
      .filter(
        (step): step is AgentRunStep & { screenshotKey?: unknown } =>
          !!step && typeof step === "object" && typeof step.step === "number",
      )
      .map(async ({ screenshotKey, ...step }) => ({
        ...step,
        screenshotUrl: await screenshotUrl(agentRunId, screenshotKey),
      })),
  );

  return {
    status: typeof data.status === "string" ? data.status : "unknown",
    error: typeof data.error === "string" ? data.error : null,
    findings: Array.isArray(data.findings)
      ? data.findings.filter((f): f is string => typeof f === "string")
      : [],
    apps: Array.isArray(data.apps)
      ? (data.apps as Array<{ locator: string }>)
      : [],
    steps,
    usability: coerceUsability(data.usability),
  };
}

/**
 * The steps a running run has reported so far (progress.json), from its
 * current lease only, with signed links for the screenshots uploaded so far.
 * Empty on any read error: the page then shows the plain "in progress" state.
 */
async function loadLiveSteps(
  agentRunId: string,
  leaseId: string | null,
): Promise<AgentRunStep[]> {
  if (!process.env._AWS_UPLOAD_BUCKET || !leaseId) return [];
  try {
    const stored = await getJson(progressKey(agentRunId));
    return await Promise.all(
      liveSteps(stored, leaseId).map(async ({ screenshotKey, ...step }) => ({
        ...step,
        screenshotUrl: await screenshotUrl(agentRunId, screenshotKey),
      })),
    );
  } catch {
    return [];
  }
}

/**
 * Fetches an agent run and its associated trace run details.
 * @param agentRunId Id of the agent run to inspect.
 */
export async function getAgentRunTrace(
  agentRunId: string,
): Promise<ActionPayload<AgentRunTraceResult>> {
  if (!isValidObjectId(agentRunId)) {
    return { ok: false, message: "Invalid agent run ID.", data: null };
  }

  const session = await requireAuth();
  if (!session || !session.user || !session.user.id) {
    return { ok: false, message: "User not authenticated.", data: null };
  }
  // The viewer page shows NotAuthorized for this exact message.
  if (!isLabMember(session)) {
    return { ok: false, message: "Unauthorized.", data: null };
  }

  try {
    const agentRun = await prisma.agentRun.findUnique({
      where: { id: agentRunId },
      include: { app: true },
    });

    if (!agentRun) {
      return { ok: false, message: "Agent run not found.", data: null };
    }

    if (agentRun.userId !== session.user.id && !isAdmin(session)) {
      return { ok: false, message: "Unauthorized.", data: null };
    }

    // Traces live in S3; this app never reads the worker's local copy.
    let trace = await loadTraceFromS3(agentRunId);

    // Fallback if no trace file exists yet: a running run shows the steps
    // it has reported so far.
    if (!trace) {
      trace = {
        status: agentRun.status.toLowerCase(),
        error:
          agentRun.error ??
          (agentRun.status === "FAILED"
            ? "The run failed before recording steps."
            : null),
        // A running run, or one stopped from the app, shows the steps it
        // reported so far.
        steps:
          agentRun.status === "RUNNING" || isStopped(agentRun)
            ? await loadLiveSteps(agentRunId, agentRun.leaseId)
            : [],
        findings: [],
        usability: null,
      };
    }

    return {
      ok: true,
      message: "Agent run trace retrieved.",
      data: {
        agentRun,
        trace,
      },
    };
  } catch (error) {
    console.error("Error fetching agent run trace:", error);
    return {
      ok: false,
      message: "Failed to fetch agent run trace.",
      data: null,
    };
  }
}

/**
 * Stops a queued or running run: the person who started it, or an admin.
 * One conditional write; the worker sees the run is no longer RUNNING at
 * its next call (within about 10 s), stops dcc and reports nothing more.
 * The lease id is kept, so the page still shows the steps reported so far.
 * @param agentRunId Id of the run to stop.
 */
export async function stopAgentRun(
  agentRunId: string,
): Promise<ActionPayload<{ stopped: true }>> {
  const id = objectIdSchema.safeParse(agentRunId);
  if (!id.success) {
    return { ok: false, message: "Invalid agent run ID.", data: null };
  }

  const session = await requireAuth();
  if (!session?.user?.id) {
    return { ok: false, message: "User not authenticated.", data: null };
  }
  if (!isLabMember(session)) {
    return roleDenied("Agent runs are open to lab members only.");
  }

  try {
    const run = await prisma.agentRun.findUnique({
      where: { id: id.data },
      select: { userId: true, status: true },
    });
    if (!run) {
      return { ok: false, message: "Agent run not found.", data: null };
    }
    const owner = run.userId === session.user.id;
    if (!owner && !isAdmin(session)) {
      return { ok: false, message: "Unauthorized.", data: null };
    }
    if (!isStoppable(run.status)) {
      return { ok: false, message: "This run already finished.", data: null };
    }

    const { count } = await prisma.agentRun.updateMany({
      where: { id: id.data, status: { in: ["QUEUED", "RUNNING"] } },
      data: {
        status: "FAILED",
        outcome: STOPPED_OUTCOME,
        error: stopReason(!owner),
        leaseExpiresAt: null,
        finishedAt: new Date(),
      },
    });
    // Finished between the read and the write: the worker's result stands.
    if (count === 0) {
      return { ok: false, message: "This run already finished.", data: null };
    }
    return { ok: true, message: "Run stopped.", data: { stopped: true } };
  } catch (error) {
    console.error(`Stopping agent run ${id.data} failed:`, error);
    return {
      ok: false,
      message: "Could not stop the run. Try again.",
      data: null,
    };
  }
}

/**
 * Deletes a queued, failed or stopped run: the row, then its files in the
 * upload bucket (screenshots, progress.json, result.json). Running runs must
 * be stopped first and completed runs are kept (see isDeletable). The worker
 * Mac's own trace copy stays; the app cannot reach it.
 */
export async function deleteAgentRun(
  agentRunId: string,
): Promise<ActionPayload<{ deleted: true }>> {
  const id = objectIdSchema.safeParse(agentRunId);
  if (!id.success) {
    return { ok: false, message: "Invalid agent run ID.", data: null };
  }

  const session = await requireAuth();
  if (!session?.user?.id) {
    return { ok: false, message: "User not authenticated.", data: null };
  }
  if (!isLabMember(session)) {
    return roleDenied("Agent runs are open to lab members only.");
  }

  try {
    const run = await prisma.agentRun.findUnique({
      where: { id: id.data },
      select: { userId: true, status: true, outcome: true },
    });
    if (!run) {
      return {
        ok: false,
        message: "This run was already deleted.",
        data: null,
      };
    }
    if (run.userId !== session.user.id && !isAdmin(session)) {
      return { ok: false, message: "Unauthorized.", data: null };
    }
    if (!isDeletable(run)) {
      return {
        ok: false,
        message:
          run.status === "RUNNING"
            ? "This run is still running. Stop it first, then delete it."
            : "Completed runs are kept and cannot be deleted.",
        data: null,
      };
    }

    // Atomic guard: a worker may claim a queued run between the read and
    // this write; then nothing is deleted.
    const { count } = await prisma.agentRun.deleteMany({
      where: { id: id.data, status: { in: [...DELETABLE_STATUSES] } },
    });
    if (count === 0) {
      return {
        ok: false,
        message: "This run just started. Stop it first, then delete it.",
        data: null,
      };
    }
  } catch (error) {
    console.error(`Deleting agent run ${id.data} failed:`, error);
    return {
      ok: false,
      message: "Could not delete the run. Try again.",
      data: null,
    };
  }

  // The row is gone, so no worker can get upload URLs for it any more. File
  // cleanup failing does not undo the delete; the leftover keys are logged.
  try {
    const keys = await listKeys(runPrefix(id.data));
    const failed = keys.length > 0 ? await deleteKeys(keys) : [];
    if (failed.length > 0) {
      console.error(
        `Agent run ${id.data} deleted; ${failed.length} of its files were not: ${failed.join(", ")}`,
      );
    }
  } catch (error) {
    console.error(
      `Agent run ${id.data} deleted; removing its files under ${runPrefix(id.data)} failed:`,
      error,
    );
  }
  return { ok: true, message: "Run deleted.", data: { deleted: true } };
}
