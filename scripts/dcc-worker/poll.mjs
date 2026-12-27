import { isRetryable } from "./api.mjs";
import { targetProblem } from "./target.mjs";
import { createProgressReporter } from "./progress.mjs";
import { FIRST_RETRY_MS, MAX_RETRY_MS } from "./brain-health.mjs";

/**
 * The worker loop: claim a run, keep its lease alive while dcc works, upload
 * the screenshots, report the result, repeat. One run at a time: the brain
 * model and the phone are both single-user.
 *
 * The trace folder dcc writes under DCC_TRACE_ROOT is never deleted here: it
 * is the lab's local backup of every run, and its path goes to the app as
 * workerTraceDir.
 */

// Every 10 s, so a run stopped from the app stops here within about 10 s.
export const HEARTBEAT_MS = 10_000;
export const IDLE_POLL_MS = 10_000;
/** After putting a run back (phone busy), wait before claiming again. */
export const BUSY_BACKOFF_MS = 60_000;
/** Back-off after the app could not be reached, doubling up to the max. */
export const ERROR_BACKOFF_MS = 5_000;
export const MAX_ERROR_BACKOFF_MS = 5 * 60_000;
/** Keep the completion body under the app's 2 MB limit, with headroom. */
export const MAX_RESULT_BYTES = 1_900_000;

const OUTCOMES = new Set([
  "success",
  "infeasible",
  "needs_help",
  "budget_exhausted",
  "error",
]);

/**
 * @param {string} status dcc's result.json status
 * @returns {string} one of the outcomes the app accepts
 */
export function toOutcome(status) {
  return OUTCOMES.has(status) ? status : "error";
}

/**
 * Retries a call on network trouble or a 5xx, with doubling waits.
 * @template T
 * @param {() => Promise<T>} fn
 * @param {{tries?: number, firstDelayMs?: number, sleep: (ms: number) => Promise<void>}} opts
 * @returns {Promise<T>}
 */
export async function withRetry(fn, opts) {
  const tries = opts.tries ?? 6;
  let delay = opts.firstDelayMs ?? 2_000;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= tries || !isRetryable(err)) throw err;
      await opts.sleep(delay);
      delay *= 2;
    }
  }
}

/**
 * Uploads each step's screenshot and swaps the image for its S3 key. A step
 * whose upload fails keeps no key (the viewer shows "no screenshot"); the
 * image is still in the local trace folder.
 * @param {{agentRunId: string, leaseId: string}} job
 * @param {Array<Record<string, unknown>>} steps result.json steps; may carry screenshotBase64
 * @param {Map<number, string>} [already] step -> key of screenshots uploaded
 *   while the run went on (live progress); those are not uploaded again
 * @returns {Promise<Array<Record<string, unknown>> | null>} null when the lease is lost
 */
export async function uploadScreenshots(job, steps, deps, already = new Map()) {
  const prepared = steps.map((raw, i) => {
    const step = raw && typeof raw === "object" ? raw : {};
    const { screenshotBase64, ...rest } = step;
    const number = typeof step.step === "number" ? step.step : i;
    // Uploaded while the run went on: same key, nothing to send again.
    if (already.has(number)) {
      return {
        step: { ...rest, step: number, screenshotKey: already.get(number) },
        bytes: null,
      };
    }
    const bytes =
      typeof screenshotBase64 === "string" && screenshotBase64
        ? Buffer.from(screenshotBase64.split(",").pop(), "base64")
        : null;
    return { step: { ...rest, step: number }, bytes };
  });

  const wanted = prepared
    .filter((p) => p.bytes && p.bytes.length > 0)
    .map((p) => ({ step: p.step.step, bytes: p.bytes.length }));
  if (wanted.length === 0) return prepared.map((p) => p.step);

  const uploads = await withRetry(
    () => deps.api.uploadUrls(job.agentRunId, job.leaseId, wanted),
    { sleep: deps.sleep },
  );
  if (uploads === null) return null;
  const linkFor = new Map(uploads.map((u) => [u.step, u]));

  const out = [];
  for (const p of prepared) {
    const link = p.bytes ? linkFor.get(p.step.step) : undefined;
    if (!link) {
      out.push(p.step);
      continue;
    }
    try {
      await withRetry(() => deps.api.putScreenshot(link.url, p.bytes), {
        tries: 3,
        sleep: deps.sleep,
      });
      out.push({ ...p.step, screenshotKey: link.key });
    } catch (err) {
      deps.log(
        `run ${job.agentRunId}: screenshot for step ${p.step.step} not uploaded (${err instanceof Error ? err.message : String(err)})`,
      );
      out.push(p.step);
    }
  }
  return out;
}

/**
 * Runs one claimed job to the end: completed, released, or abandoned because
 * the lease was lost.
 * @param {{agentRunId: string, leaseId: string, targetInput: string, description: string}} job
 * @param {{
 *   api: ReturnType<typeof import("./api.mjs").createWorkerApi>,
 *   runAndAssess: (job: object, opts: {signal: AbortSignal, onTraceDir?: (dir: string) => void, onRunEnd?: () => Promise<void>}) => Promise<{status: string, error?: string, traceDir?: string, busy?: boolean, result?: Record<string, unknown>}>,
 *   ios: boolean,
 *   sleep: (ms: number) => Promise<void>,
 *   log: (line: string) => void,
 *   shutdown?: AbortSignal,
 *   heartbeatMs?: number,
 *   progressMs?: number,
 * }} deps
 * @returns {Promise<"completed" | "released" | "lease_lost">}
 */
export async function processJob(job, deps) {
  const id = job.agentRunId;
  const problem = targetProblem(job.targetInput, deps.ios);
  if (problem !== null) {
    const ok = await withRetry(
      () =>
        deps.api.complete(id, {
          leaseId: job.leaseId,
          outcome: "error",
          error: problem,
        }),
      { sleep: deps.sleep },
    );
    return ok ? "completed" : "lease_lost";
  }

  // Stops dcc when the lease is lost or the worker is shutting down.
  const stop = new AbortController();
  let leaseLost = false;
  const onShutdown = () => stop.abort();
  deps.shutdown?.addEventListener("abort", onShutdown);
  const beat = setInterval(async () => {
    try {
      if (!(await deps.api.heartbeat(id, job.leaseId))) {
        leaseLost = true;
        stop.abort();
      }
    } catch (err) {
      // The lease outlasts a few missed beats; keep going.
      deps.log(
        `run ${id}: heartbeat failed (${err instanceof Error ? err.message : String(err)})`,
      );
    }
  }, deps.heartbeatMs ?? HEARTBEAT_MS);

  // The steps so far, for the run page, while dcc works.
  const progress = createProgressReporter({
    api: deps.api,
    job,
    log: deps.log,
    // A refused progress call means the same as a refused heartbeat.
    onLeaseLost: () => {
      leaseLost = true;
      stop.abort();
    },
    ...(deps.progressMs !== undefined ? { intervalMs: deps.progressMs } : {}),
  });

  try {
    const run = await deps.runAndAssess(job, {
      signal: stop.signal,
      onTraceDir: progress.start,
      onRunEnd: progress.flush,
    });

    if (leaseLost) {
      deps.log(
        `run ${id}: lease lost or stopped from the app; trace kept at ${run.traceDir ?? "(none)"}`,
      );
      return "lease_lost";
    }
    if (run.busy || deps.shutdown?.aborted) {
      const reason = deps.shutdown?.aborted
        ? "the worker is shutting down"
        : (run.error ?? "the lab phone is busy");
      await withRetry(() => deps.api.release(id, job.leaseId, reason), {
        sleep: deps.sleep,
      });
      return "released";
    }

    let result = run.result;
    if (result && Array.isArray(result.steps)) {
      const steps = await uploadScreenshots(
        job,
        result.steps,
        deps,
        progress.uploaded(),
      );
      if (steps === null) return "lease_lost";
      result = { ...result, steps };
    }

    const body = {
      leaseId: job.leaseId,
      outcome: toOutcome(run.status),
      ...(run.error ? { error: String(run.error).slice(0, 4000) } : {}),
      ...(run.traceDir ? { workerTraceDir: run.traceDir } : {}),
      ...(result ? { result } : {}),
    };
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_RESULT_BYTES) {
      delete body.result;
      body.error = `The trace was too large to send; it is kept on the lab Mac at ${run.traceDir}.`;
    }

    const ok = await withRetry(() => deps.api.complete(id, body), {
      sleep: deps.sleep,
    });
    if (!ok)
      deps.log(
        `run ${id}: lease lost before completion; trace kept at ${run.traceDir}`,
      );
    return ok ? "completed" : "lease_lost";
  } finally {
    clearInterval(beat);
    progress.stop();
    deps.shutdown?.removeEventListener("abort", onShutdown);
  }
}

/**
 * Claims and runs jobs until `shutdown` aborts.
 * @param {Parameters<typeof processJob>[1] & {shutdown: AbortSignal, idlePollMs?: number}} deps
 */
export async function runWorkerLoop(deps) {
  let errorDelay = ERROR_BACKOFF_MS;
  let brainDelay = FIRST_RETRY_MS;
  let brainDown = false;
  while (!deps.shutdown.aborted) {
    let job;
    try {
      job = await deps.api.claim({ ios: deps.ios });
      errorDelay = ERROR_BACKOFF_MS;
    } catch (err) {
      deps.log(
        `claim failed (${err instanceof Error ? err.message : String(err)}); retrying in ${errorDelay / 1000}s`,
      );
      await deps.sleep(errorDelay);
      errorDelay = Math.min(errorDelay * 2, MAX_ERROR_BACKOFF_MS);
      continue;
    }
    if (!job) {
      await deps.sleep(deps.idlePollMs ?? IDLE_POLL_MS);
      continue;
    }

    deps.log(
      `run ${job.agentRunId} claimed (attempt ${job.attempt}): ${job.targetInput}`,
    );
    // Probed only once there is a run to do, so an idle worker leaves the
    // server alone. A release doesn't spend one of the run's attempts.
    if (deps.checkBrain) {
      const health = await deps.checkBrain();
      if (!health.ok) {
        const why = `the brain's model server is not answering (${health.why})`;
        deps.log(
          `run ${job.agentRunId}: ${brainDown ? "brain still down" : "brain down"}, handing the run back (${health.why}); checking again in ${brainDelay / 1000}s`,
        );
        brainDown = true;
        try {
          await withRetry(
            () => deps.api.release(job.agentRunId, job.leaseId, why),
            { sleep: deps.sleep },
          );
        } catch (err) {
          // The lease runs out and the app hands the run out again.
          deps.log(
            `run ${job.agentRunId}: release failed (${err instanceof Error ? err.message : String(err)})`,
          );
        }
        await deps.sleep(brainDelay);
        brainDelay = Math.min(brainDelay * 2, MAX_RETRY_MS);
        continue;
      }
      if (brainDown) deps.log("brain answering again");
      brainDown = false;
      brainDelay = FIRST_RETRY_MS;
    }
    try {
      const outcome = await processJob(job, deps);
      deps.log(`run ${job.agentRunId}: ${outcome}`);
      if (outcome === "released") await deps.sleep(BUSY_BACKOFF_MS);
    } catch (err) {
      // The lease runs out and the app hands the run out again (or fails it).
      deps.log(
        `run ${job.agentRunId}: could not finish (${err instanceof Error ? err.message : String(err)})`,
      );
      await deps.sleep(errorDelay);
    }
  }
}
