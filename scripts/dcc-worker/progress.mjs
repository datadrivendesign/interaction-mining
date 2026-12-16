import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isRetryable } from "./api.mjs";

/**
 * Live progress: while dcc runs, report the steps it has finished, with their
 * screenshots, so the run page can show them before the run ends.
 *
 * dcc writes each finished step to <traceDir>/steps/<0000>/record.json with
 * an atomic write, so a reader never sees half a file. Every few seconds the
 * reporter reads them all and, when anything changed, sends the whole list.
 * Sending the whole list makes each update stand alone: a lost one is fixed
 * by the next. Only the fields the page shows are sent; anything else in the
 * record (the person's reply to an ask_user step, for one) stays on d3po.
 *
 * Progress is a nicety: nothing here can fail or slow the run.
 */

export const PROGRESS_MS = 5_000;
/** The app refuses longer reasons; trim rather than lose the update. */
export const MAX_STEP_TEXT = 4000;
/** The app's cap on steps per run. */
export const MAX_PROGRESS_STEPS = 60;
/** Ticks a screenshot upload is tried before it is left for the run's end. */
export const MAX_UPLOAD_TRIES = 3;
/** The app signs links for screenshots up to this size. */
const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;

const STEP_DIR = /^\d{1,4}$/;

/**
 * The page's fields of one record.json, or null when it is not usable.
 * @param {unknown} record
 * @param {number} dirStep the step number from the folder name
 */
export function toProgressStep(record, dirStep) {
  if (!record || typeof record !== "object") return null;
  const r = /** @type {Record<string, unknown>} */ (record);
  const action = r.action;
  if (
    !action ||
    typeof action !== "object" ||
    typeof (/** @type {any} */ (action).type) !== "string"
  ) {
    return null;
  }
  const step =
    Number.isInteger(r.step) && r.step >= 0 && r.step <= 9999
      ? r.step
      : dirStep;
  const text = (v) =>
    typeof v === "string" ? v.slice(0, MAX_STEP_TEXT) : undefined;
  const reason = text(r.reason);
  const reflection = text(r.reflection);
  return {
    step,
    ...(reason !== undefined ? { reason } : {}),
    ...(reflection !== undefined ? { reflection } : {}),
    action: {
      ...action,
      type: /** @type {any} */ (action).type.slice(0, 100),
    },
    ...(typeof r.latencyMs === "number" && r.latencyMs >= 0
      ? { latencyMs: r.latencyMs }
      : {}),
    ...(typeof r.capturedAt === "string"
      ? { capturedAt: r.capturedAt.slice(0, 40) }
      : {}),
  };
}

/**
 * Every finished step in a trace folder, in step order. Missing folders,
 * unreadable or unparsable records are skipped: dcc may still be writing.
 * @param {string} traceDir
 * @param {{readdir?: typeof readdir, readFile?: typeof readFile}} [fs]
 */
export async function readStepRecords(traceDir, fs = {}) {
  const readdirFn = fs.readdir ?? readdir;
  const readFileFn = fs.readFile ?? readFile;
  let names;
  try {
    names = await readdirFn(path.join(traceDir, "steps"));
  } catch {
    return [];
  }
  const steps = [];
  for (const name of names.map(String)) {
    if (!STEP_DIR.test(name)) continue;
    let record;
    try {
      record = JSON.parse(
        await readFileFn(
          path.join(traceDir, "steps", name, "record.json"),
          "utf8",
        ),
      );
    } catch {
      continue;
    }
    const step = toProgressStep(record, Number(name));
    if (step) steps.push(step);
  }
  return steps.sort((a, b) => a.step - b.step).slice(0, MAX_PROGRESS_STEPS);
}

/**
 * A step's screenshot as dcc wrote it, or null when there is none (yet).
 * @param {string} traceDir
 * @param {number} step
 */
export async function readStepScreenshot(traceDir, step) {
  try {
    return await readFile(
      path.join(
        traceDir,
        "steps",
        String(step).padStart(4, "0"),
        "screenshot.png",
      ),
    );
  } catch {
    return null;
  }
}

/**
 * @param {{
 *   api: {
 *     progress?: (id: string, leaseId: string, steps: object[]) => Promise<boolean | null>,
 *     uploadUrls?: (id: string, leaseId: string, shots: Array<{step: number, bytes: number}>) => Promise<null | Array<{step: number, key: string, url: string}>>,
 *     putScreenshot?: (url: string, bytes: Buffer) => Promise<void>,
 *   },
 *   job: {agentRunId: string, leaseId: string},
 *   log: (line: string) => void,
 *   intervalMs?: number,
 *   read?: (traceDir: string) => Promise<object[]>,
 *   readScreenshot?: (traceDir: string, step: number) => Promise<Buffer | null>,
 *   onLeaseLost?: () => void,
 * }} opts
 */
export function createProgressReporter(opts) {
  const id = opts.job.agentRunId;
  const read = opts.read ?? ((dir) => readStepRecords(dir));
  const readScreenshot = opts.readScreenshot ?? readStepScreenshot;
  const canUpload =
    typeof opts.api.uploadUrls === "function" &&
    typeof opts.api.putScreenshot === "function";
  /** step -> S3 key of its uploaded screenshot */
  const uploaded = new Map();
  /** step -> failed upload tries */
  const failures = new Map();
  let traceDir = null;
  let timer = null;
  let lastSent = null;
  let inFlight = null;
  let warned = false;
  let uploadWarned = false;
  // An app without the progress route (or a fake without it) turns it off.
  let stopped = typeof opts.api.progress !== "function";

  function uploadFailed(steps, err) {
    for (const step of steps) failures.set(step, (failures.get(step) ?? 0) + 1);
    if (!uploadWarned) {
      const why = err instanceof Error ? err.message : String(err);
      opts.log(`run ${id}: live screenshot upload failed (${why}); will retry`);
      uploadWarned = true;
    }
  }

  /**
   * Uploads the screenshots of finished steps not uploaded yet. Failures are
   * retried on later ticks, MAX_UPLOAD_TRIES at most; the run's end uploads
   * whatever is left. The links never reach the log.
   */
  async function uploadNew(steps) {
    const wanted = [];
    for (const { step } of steps) {
      if (uploaded.has(step) || (failures.get(step) ?? 0) >= MAX_UPLOAD_TRIES) {
        continue;
      }
      const bytes = await readScreenshot(traceDir, step);
      if (!bytes || bytes.length === 0 || bytes.length > MAX_SCREENSHOT_BYTES) {
        continue;
      }
      wanted.push({ step, bytes });
    }
    if (wanted.length === 0) return;

    let links;
    try {
      links = await opts.api.uploadUrls(
        id,
        opts.job.leaseId,
        wanted.map(({ step, bytes }) => ({ step, bytes: bytes.length })),
      );
    } catch (err) {
      uploadFailed(
        wanted.map((w) => w.step),
        err,
      );
      return;
    }
    if (links === null) {
      leaseLost();
      return;
    }
    const linkFor = new Map(links.map((l) => [l.step, l]));
    for (const { step, bytes } of wanted) {
      const link = linkFor.get(step);
      if (!link) continue;
      try {
        await opts.api.putScreenshot(link.url, bytes);
        uploaded.set(step, link.key);
      } catch (err) {
        uploadFailed([step], err);
      }
    }
  }

  /** The app refused this lease: stop reporting and tell the job, so dcc
   * stops now rather than at the next heartbeat. */
  function leaseLost() {
    stopped = true;
    opts.onLeaseLost?.();
  }

  async function send() {
    const records = await read(traceDir);
    if (records.length === 0) return;
    if (canUpload) await uploadNew(records);
    if (stopped) return;
    const steps = records.map((s) =>
      uploaded.has(s.step) ? { ...s, screenshotKey: uploaded.get(s.step) } : s,
    );
    const body = JSON.stringify(steps);
    if (body === lastSent) return;
    try {
      const sent = await opts.api.progress(id, opts.job.leaseId, steps);
      if (sent === true) {
        lastSent = body;
        warned = false;
        return;
      }
      // false: the lease is lost, or the run was stopped from the app;
      // null: this app has no progress route.
      if (sent === false) leaseLost();
      stopped = true;
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      if (!isRetryable(err)) {
        opts.log(`run ${id}: progress updates stopped (${why})`);
        stopped = true;
      } else if (!warned) {
        opts.log(`run ${id}: progress update failed (${why}); will retry`);
        warned = true;
      }
    }
  }

  function tick() {
    if (stopped || traceDir === null || inFlight) return inFlight;
    inFlight = send().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  return {
    /** dcc is about to write here: start reporting. */
    start(dir) {
      traceDir = dir;
      if (stopped || timer !== null) return;
      timer = setInterval(tick, opts.intervalMs ?? PROGRESS_MS);
      timer.unref?.();
    },
    /** dcc has exited: send the last steps once, then stop the timer. */
    async flush() {
      if (timer !== null) clearInterval(timer);
      timer = null;
      if (inFlight) await inFlight;
      await tick();
    },
    /** step -> key of every screenshot already uploaded, for the completion. */
    uploaded() {
      return new Map(uploaded);
    },
    stop() {
      stopped = true;
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  };
}
