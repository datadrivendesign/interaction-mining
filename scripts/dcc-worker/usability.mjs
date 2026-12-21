import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";

// Usability assessment of a finished `dcc run`.
//
// Two layers, kept separate so the viewer can show each on its own:
//   metrics — deterministic numbers read off the trace (steps, time, distinct
//             screens, dead actions, backtracks, execution failures ...). No
//             model involved; reproducible from the trace directory alone.
//   judge   — a vision model's reading of the same trace: task completion,
//             Single Ease Question (1–7), the minimum screens/steps a competent
//             first-time user would need (the efficiency reference), obstacles,
//             and Nielsen-heuristic issues with a severity 0–4 and a fix.
// Lostness (Smith 1996) needs both: N distinct screens, S screens visited,
// R minimum screens — L = sqrt((N/S - 1)^2 + (R/N - 1)^2). Under 0.4 reads as
// "not lost", over 0.5 as "lost".

export const NIELSEN_HEURISTICS = Object.freeze({
  visibility: "Visibility of system status",
  match: "Match between system and the real world",
  control: "User control and freedom",
  consistency: "Consistency and standards",
  error_prevention: "Error prevention",
  recognition: "Recognition rather than recall",
  flexibility: "Flexibility and efficiency of use",
  minimalism: "Aesthetic and minimalist design",
  error_recovery: "Help users recognize, diagnose, and recover from errors",
  help: "Help and documentation",
});

export const OBSTACLE_KINDS = Object.freeze([
  "navigation",
  "discoverability",
  "feedback",
  "error",
  "wall",
  "performance",
  "content",
  "agent",
  "other",
]);

// Actions that end the loop or report without touching the UI.
const TERMINAL_ACTIONS = new Set(["done", "finding", "ask_user"]);

const DEFAULT_MODEL = "gemma4:31b";
const DEFAULT_OLLAMA_URL = "http://localhost:11434";
const DEFAULT_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_MAX_IMAGES = 16;

function sha1(data) {
  return createHash("sha1").update(data).digest("hex");
}

async function readJson(readFileFn, filePath) {
  try {
    return JSON.parse(await readFileFn(filePath, "utf8"));
  } catch {
    return null;
  }
}

function stepNumber(step, index) {
  return typeof step?.step === "number" ? step.step : index;
}

function stepDir(traceDir, n) {
  return path.join(traceDir, "steps", String(n).padStart(4, "0"));
}

/**
 * Reads the per-step files dcc persists next to each screenshot and derives a
 * screen key per step: the frame locator plus a hash of the semantic tree (or
 * of the screenshot when there is no tree). Two steps with the same key saw
 * the same screen.
 * @param {string} traceDir
 * @param {Array<Record<string, unknown>>} steps result.json steps (may carry screenshotBase64)
 * @param {typeof readFile} [readFileFn]
 */
export async function readStepArtifacts(
  traceDir,
  steps,
  readFileFn = readFile,
) {
  const artifacts = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] ?? {};
    const n = stepNumber(step, i);
    const dir = stepDir(traceDir, n);
    const frame = await readJson(readFileFn, path.join(dir, "frame.json"));
    const execution = await readJson(
      readFileFn,
      path.join(dir, "execution.json"),
    );

    let screenshotBase64 =
      typeof step.screenshotBase64 === "string" && step.screenshotBase64
        ? step.screenshotBase64
        : null;
    if (!screenshotBase64) {
      try {
        const bytes = await readFileFn(path.join(dir, "screenshot.png"));
        screenshotBase64 = Buffer.isBuffer(bytes)
          ? bytes.toString("base64")
          : Buffer.from(String(bytes)).toString("base64");
      } catch {
        screenshotBase64 = null;
      }
    }

    const locator = typeof frame?.locator === "string" ? frame.locator : null;
    let contentKey = null;
    if (frame && frame.semanticTree != null) {
      contentKey = sha1(JSON.stringify(frame.semanticTree));
    } else if (screenshotBase64) {
      contentKey = sha1(screenshotBase64);
    }

    artifacts.push({
      step: n,
      locator,
      screenKey: contentKey ? `${locator ?? ""}#${contentKey}` : null,
      executionOk:
        execution && typeof execution === "object"
          ? execution.success !== false
          : null,
      screenshotBase64,
    });
  }
  return artifacts;
}

function sameAction(a, b) {
  if (!a || !b || a.type !== b.type) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

function parseTime(value) {
  const t = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(t) ? t : null;
}

/**
 * Deterministic usability metrics from the trace.
 * @param {{
 *   status: string,
 *   steps: Array<Record<string, unknown>>,
 *   artifacts: Array<{screenKey: string|null, executionOk: boolean|null}>,
 *   session?: Record<string, unknown>|null,
 *   findings?: unknown[],
 * }} input
 */
export function computeMetrics({
  status,
  steps,
  artifacts,
  session,
  findings,
}) {
  const n = steps.length;
  const keys = artifacts.map((a) => a?.screenKey ?? null);
  const visited = keys.filter(Boolean);
  const distinct = new Set(visited).size;

  let deadActions = 0;
  let repeatedActions = 0;
  let backtracks = 0;
  let executionFailures = 0;
  let actionCount = 0;
  const seen = new Set();

  for (let i = 0; i < n; i++) {
    const key = keys[i];
    if (key) {
      if (seen.has(key) && key !== keys[i - 1]) backtracks++;
      seen.add(key);
    }
    if (artifacts[i]?.executionOk === false) executionFailures++;

    const action = steps[i]?.action;
    if (!action || TERMINAL_ACTIONS.has(action.type)) continue;
    actionCount++;
    if (i + 1 < n && key && keys[i + 1] === key) deadActions++;
    if (i > 0 && sameAction(steps[i - 1]?.action, action)) repeatedActions++;
  }

  // Back-and-forth: a step that returns to the screen of two steps earlier
  // after leaving it. The Al Jazeera run (2026-12-03) alternated Topics and
  // Listen for eleven steps because a tap aimed at a half-hidden row landed
  // on the tab bar; the judge read it as a broken link in the app. The judge
  // is told about the pattern so it attributes it to the agent.
  const loopSteps = [];
  for (let i = 2; i < n; i++) {
    if (keys[i] && keys[i] === keys[i - 2] && keys[i] !== keys[i - 1]) {
      loopSteps.push(i);
    }
  }
  const backAndForth = loopSteps.length;
  let loop = null;
  if (backAndForth >= 3) {
    const first = loopSteps[0] - 2;
    const last = loopSteps[loopSteps.length - 1];
    const actions = [];
    for (let i = first; i <= last; i++) {
      const d = describeAction(steps[i]?.action);
      if (!actions.includes(d)) actions.push(d);
    }
    loop = { firstStep: first, lastStep: last, count: backAndForth, actions };
  }

  const thinkMs = steps.reduce(
    (acc, s) => acc + (typeof s?.latencyMs === "number" ? s.latencyMs : 0),
    0,
  );
  // capturedAt stamps the frame BEFORE the brain thinks about it, so the run
  // ends at the last frame's capture plus that step's latency.
  const startedAt = parseTime(session?.startedAt);
  const last = steps[n - 1];
  const lastCapturedAt = parseTime(last?.capturedAt);
  const lastLatency = typeof last?.latencyMs === "number" ? last.latencyMs : 0;
  const durationMs =
    startedAt !== null && lastCapturedAt !== null && lastCapturedAt >= startedAt
      ? lastCapturedAt + lastLatency - startedAt
      : thinkMs;

  const done = steps.find((s) => s?.action?.type === "done")?.action;

  return {
    outcome: status,
    completed: status === "success",
    claimedStatus: typeof done?.status === "string" ? done.status : null,
    claimReason: typeof done?.reason === "string" ? done.reason : null,
    stepCount: n,
    actionCount,
    durationMs,
    thinkMs,
    screensVisited: visited.length,
    distinctScreens: distinct,
    deadActions,
    repeatedActions,
    backtracks,
    backAndForth,
    loop,
    executionFailures,
    findingsCount: Array.isArray(findings) ? findings.length : 0,
    helpRequested: status === "needs_help",
  };
}

/**
 * Smith's lostness: N distinct screens, S screens visited, R minimum needed.
 * Returns null when any term is missing or zero.
 */
export function lostness(distinctScreens, screensVisited, minimumScreens) {
  const N = Number(distinctScreens);
  const S = Number(screensVisited);
  const R = Number(minimumScreens);
  if (!(N > 0) || !(S > 0) || !(R > 0)) return null;
  const value = Math.sqrt(Math.pow(N / S - 1, 2) + Math.pow(R / N - 1, 2));
  return Math.round(value * 1000) / 1000;
}

const JUDGE_SYSTEM_PROMPT = `You are a usability evaluator. You will review a recorded attempt by an automated agent to complete one task in an app or website. You get the task, the agent's step-by-step reasoning and actions, and the screenshot the agent saw at each step (the images are in step order; the step list says which image belongs to which step).

Judge the INTERFACE, not the agent. Separate problems caused by the design (hidden or unlabeled controls, unclear wording, missing feedback, dead ends, sign-in or paywall walls, slow or broken screens) from the agent's own mistakes, and only report design problems as issues.

Agent mistakes look like this: the same tap repeated with the same wrong result; going back and forth between two screens; a tap that opens something other than the control the agent named (the control was partly off screen or the tap was mis-aimed); giving up early. Report those under obstacles with kind "agent". They are never issues, and a control is not "broken" because the agent's tap on it kept landing elsewhere — call a control broken only when a screenshot shows the control itself, clearly tapped, leading to the wrong place.

Score with standard usability measures:
- taskCompleted: "yes", "partial" or "no" — judged from the screenshots, not from what the agent claimed.
- easeOfUse: the Single Ease Question, an integer 1–7 (1 = very difficult, 7 = very easy) for a competent first-time user doing this task in this interface.
- minimumScreens and minimumSteps: the fewest distinct screens and the fewest actions a competent first-time user would need for this task in this interface (the efficiency reference).
- obstacles: moments where progress stalled, each with the step and a kind from: ${OBSTACLE_KINDS.join(", ")}.
- issues: design problems, each tagged with one Nielsen heuristic id from: ${Object.keys(NIELSEN_HEURISTICS).join(", ")}; a severity 0–4 (0 not a problem, 1 cosmetic, 2 minor, 3 major, 4 catastrophic); the step where it shows; a one-sentence problem; and a specific, actionable fix.
- strengths: what the interface did well, briefly.
- summary: two or three sentences for a designer.

Be concrete and cite steps. Do not invent screens you did not see. Return ONLY a JSON object with exactly these keys:
{"taskCompleted": "yes|partial|no", "completionRationale": "...", "easeOfUse": 1, "easeRationale": "...", "minimumScreens": 1, "minimumSteps": 1, "obstacles": [{"step": 0, "kind": "navigation", "description": "..."}], "issues": [{"step": 0, "heuristic": "visibility", "severity": 2, "problem": "...", "fix": "..."}], "strengths": ["..."], "summary": "..."}`;

function describeAction(action) {
  if (!action || typeof action !== "object") return "none";
  const parts = [action.type ?? "unknown"];
  if (typeof action.text === "string") parts.push(`text="${action.text}"`);
  if (action.target && typeof action.target === "object") {
    const t = action.target;
    if (typeof t.index === "number") parts.push(`target=#${t.index}`);
    else if (typeof t.description === "string")
      parts.push(`target="${t.description}"`);
    else if (typeof t.selector === "string") parts.push(`target=${t.selector}`);
  }
  if (typeof action.direction === "string")
    parts.push(`direction=${action.direction}`);
  if (typeof action.status === "string") parts.push(`status=${action.status}`);
  if (typeof action.reason === "string")
    parts.push(`reason="${action.reason}"`);
  if (typeof action.description === "string")
    parts.push(`description="${action.description}"`);
  return parts.join(" ");
}

/**
 * Picks which steps get their screenshot attached (evenly spread when there
 * are more steps than the image cap; the first and last are always kept).
 */
export function selectImageSteps(stepCount, maxImages) {
  if (stepCount <= maxImages)
    return Array.from({ length: stepCount }, (_, i) => i);
  const chosen = new Set([0, stepCount - 1]);
  const slots = Math.max(0, maxImages - 2);
  for (let k = 1; k <= slots; k++) {
    chosen.add(Math.round((k * (stepCount - 1)) / (slots + 1)));
  }
  return [...chosen].sort((a, b) => a - b);
}

/**
 * Builds the judge's user message and the ordered image list.
 */
export function buildJudgeInput({
  task,
  target,
  platform,
  status,
  steps,
  artifacts,
  metrics,
  findings,
  maxImages = DEFAULT_MAX_IMAGES,
}) {
  const withShots = steps
    .map((_, i) => i)
    .filter((i) => Boolean(artifacts[i]?.screenshotBase64));
  const chosen = new Set(
    selectImageSteps(withShots.length, maxImages).map((k) => withShots[k]),
  );
  const images = [];
  const imageIndexByStep = new Map();
  for (const i of withShots) {
    if (!chosen.has(i)) continue;
    images.push(artifacts[i].screenshotBase64);
    imageIndexByStep.set(i, images.length);
  }

  const lines = [];
  lines.push(`Task: ${task}`);
  if (target) lines.push(`Target: ${target}`);
  if (platform) lines.push(`Platform: ${platform}`);
  lines.push(`Agent outcome: ${status}`);
  if (metrics.claimReason)
    lines.push(`Agent's own closing note: ${metrics.claimReason}`);
  if (Array.isArray(findings) && findings.length > 0) {
    lines.push(`Agent findings: ${findings.map((f) => `- ${f}`).join("\n")}`);
  }
  lines.push(
    `Measured: ${metrics.stepCount} steps (${metrics.actionCount} UI actions), ` +
      `${metrics.distinctScreens} distinct screens of ${metrics.screensVisited} visited, ` +
      `${metrics.deadActions} actions that did not change the screen, ` +
      `${metrics.backtracks} returns to an earlier screen, ` +
      `${metrics.executionFailures} actions the driver could not perform, ` +
      `${Math.round(metrics.durationMs / 1000)} s wall clock.`,
  );
  if (metrics.loop) {
    const { firstStep, lastStep, count, actions } = metrics.loop;
    lines.push(
      `Pattern: steps ${firstStep}–${lastStep} went back and forth between the ` +
        `same screens ${count} times, repeating ${actions.join(" / ")}. ` +
        `This is the agent re-trying a tap that keeps landing somewhere other ` +
        `than the control it names (a control partly off screen, a mis-aimed ` +
        `tap). Treat it as an agent error (obstacle kind "agent"), not as a ` +
        `defect of that control, unless a screenshot shows the control itself ` +
        `leading to the wrong place.`,
    );
  }
  lines.push("");
  lines.push("Steps (0-based, as the agent saw them):");
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i] ?? {};
    const art = artifacts[i] ?? {};
    const img = imageIndexByStep.get(i);
    const changed =
      i + 1 < steps.length && art.screenKey && artifacts[i + 1]?.screenKey
        ? artifacts[i + 1].screenKey !== art.screenKey
          ? "screen changed after"
          : "screen unchanged after"
        : "";
    const exec = art.executionOk === false ? "driver could not perform it" : "";
    lines.push(
      `Step ${i}${img ? ` (image ${img})` : " (no image)"}` +
        (art.locator ? ` at ${art.locator}` : "") +
        `: action = ${describeAction(step.action)}` +
        (typeof step.targetLabel === "string" && step.targetLabel
          ? `; aimed at ${step.targetLabel}`
          : "") +
        (step.reason ? `; reasoning = ${step.reason}` : "") +
        (step.reflection ? `; reflection = ${step.reflection}` : "") +
        [changed, exec]
          .filter(Boolean)
          .map((s) => `; ${s}`)
          .join(""),
    );
  }
  return { content: lines.join("\n"), images };
}

function clampInt(value, min, max, fallback = null) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function normalizeHeuristic(value) {
  if (typeof value !== "string") return "other";
  const key = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
  if (key in NIELSEN_HEURISTICS) return key;
  for (const [id, label] of Object.entries(NIELSEN_HEURISTICS)) {
    if (label.toLowerCase() === value.trim().toLowerCase()) return id;
  }
  return "other";
}

/**
 * Coerces whatever the model returned into the documented shape; drops
 * entries that are not objects. Never throws.
 */
export function normalizeJudgeOutput(raw) {
  const obj = raw && typeof raw === "object" ? raw : {};
  const completed =
    typeof obj.taskCompleted === "string"
      ? obj.taskCompleted.trim().toLowerCase()
      : "";
  const taskCompleted = ["yes", "partial", "no"].includes(completed)
    ? completed
    : null;

  const obstacles = (Array.isArray(obj.obstacles) ? obj.obstacles : [])
    .filter((o) => o && typeof o === "object")
    .map((o) => ({
      step: clampInt(o.step, 0, 10_000, null),
      kind: OBSTACLE_KINDS.includes(o.kind) ? o.kind : "other",
      description: typeof o.description === "string" ? o.description : "",
    }))
    .filter((o) => o.description);

  const issues = (Array.isArray(obj.issues) ? obj.issues : [])
    .filter((it) => it && typeof it === "object")
    .map((it) => {
      const heuristic = normalizeHeuristic(it.heuristic);
      return {
        step: clampInt(it.step, 0, 10_000, null),
        heuristic,
        heuristicLabel: NIELSEN_HEURISTICS[heuristic] ?? "Other",
        severity: clampInt(it.severity, 0, 4, 2),
        problem: typeof it.problem === "string" ? it.problem : "",
        fix: typeof it.fix === "string" ? it.fix : "",
      };
    })
    .filter((it) => it.problem)
    .sort((a, b) => b.severity - a.severity);

  return {
    taskCompleted,
    completionRationale:
      typeof obj.completionRationale === "string"
        ? obj.completionRationale
        : "",
    easeOfUse: clampInt(obj.easeOfUse, 1, 7, null),
    easeRationale:
      typeof obj.easeRationale === "string" ? obj.easeRationale : "",
    minimumScreens: clampInt(obj.minimumScreens, 1, 10_000, null),
    minimumSteps: clampInt(obj.minimumSteps, 1, 10_000, null),
    obstacles,
    issues,
    strengths: (Array.isArray(obj.strengths) ? obj.strengths : []).filter(
      (s) => typeof s === "string" && s,
    ),
    summary: typeof obj.summary === "string" ? obj.summary : "",
  };
}

function extractJson(text) {
  if (typeof text !== "string") throw new Error("judge returned no text");
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      return JSON.parse(text.slice(start, end + 1));
    }
    throw new Error("judge returned non-JSON text");
  }
}

/**
 * One Ollama /api/chat call with the screenshots attached; two attempts.
 * @returns {Promise<ReturnType<typeof normalizeJudgeOutput>>}
 */
export async function judgeUsability(input, opts = {}) {
  const fetchFn = opts.fetchFn ?? fetch;
  const ollamaUrl = (opts.ollamaUrl ?? DEFAULT_OLLAMA_URL).replace(/\/+$/, "");
  const model = opts.model ?? DEFAULT_MODEL;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const attempts = opts.attempts ?? 2;
  const { content, images } = buildJudgeInput({
    ...input,
    maxImages: opts.maxImages ?? DEFAULT_MAX_IMAGES,
  });

  const body = {
    model,
    stream: false,
    format: "json",
    options: {
      temperature: 0,
      ...(opts.numCtx ? { num_ctx: opts.numCtx } : {}),
    },
    messages: [
      { role: "system", content: JUDGE_SYSTEM_PROMPT },
      { role: "user", content, ...(images.length > 0 ? { images } : {}) },
    ],
  };

  // A key-protected server (Ollama behind a proxy) wants the same bearer
  // token dcc's brain sends from OLLAMA_API_KEY; no key, no header.
  /** @type {Record<string, string>} */
  const headers = { "Content-Type": "application/json" };
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;

  let lastErr;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const res = await fetchFn(`${ollamaUrl}/api/chat`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`judge model responded ${res.status}`);
      }
      const data = await res.json();
      const text = data?.message?.content;
      return normalizeJudgeOutput(extractJson(text));
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr;
}

/**
 * Full assessment for one finished job. Returns null when there is nothing to
 * assess (no result or no steps) or when disabled. Never throws: a judge
 * failure yields metrics with `judge: null` and an `error` message.
 * @param {{description: string, targetInput: string}} job
 * @param {{status: string, traceDir: string, result?: Record<string, unknown>}} run
 * @param {{
 *   enabled?: boolean,
 *   ollamaUrl?: string,
 *   apiKey?: string,
 *   model?: string,
 *   timeoutMs?: number,
 *   maxImages?: number,
 *   numCtx?: number,
 *   fetchFn?: typeof fetch,
 *   readFileFn?: typeof readFile,
 *   writeFileFn?: typeof writeFile,
 *   now?: () => Date,
 * }} [opts]
 */
export async function assessUsability(job, run, opts = {}) {
  if (opts.enabled === false) return null;
  const result = run?.result;
  if (!result || !Array.isArray(result.steps) || result.steps.length === 0) {
    return null;
  }
  const readFileFn = opts.readFileFn ?? readFile;
  const writeFileFn = opts.writeFileFn ?? writeFile;
  const now = opts.now ?? (() => new Date());
  const model = opts.model ?? DEFAULT_MODEL;

  const session = await readJson(
    readFileFn,
    path.join(run.traceDir, "session.json"),
  );
  const artifacts = await readStepArtifacts(
    run.traceDir,
    result.steps,
    readFileFn,
  );
  const metrics = computeMetrics({
    status: run.status,
    steps: result.steps,
    artifacts,
    session,
    findings: result.findings,
  });

  let judge = null;
  let error;
  try {
    judge = await judgeUsability(
      {
        task: job.description,
        target: job.targetInput,
        platform: session?.provenance?.platform ?? null,
        status: run.status,
        steps: result.steps,
        artifacts,
        metrics,
        findings: result.findings,
      },
      opts,
    );
  } catch (err) {
    error = `usability judge failed: ${err instanceof Error ? err.message : String(err)}`;
  }

  const minimumScreens = judge?.minimumScreens ?? null;
  const minimumSteps = judge?.minimumSteps ?? null;
  const usability = {
    version: 1,
    assessedAt: now().toISOString(),
    model: judge ? model : null,
    metrics: {
      ...metrics,
      minimumScreens,
      minimumSteps,
      excessSteps:
        minimumSteps !== null
          ? Math.max(0, metrics.actionCount - minimumSteps)
          : null,
      lostness: lostness(
        metrics.distinctScreens,
        metrics.screensVisited,
        minimumScreens,
      ),
    },
    judge,
    ...(error ? { error } : {}),
  };

  try {
    await writeFileFn(
      path.join(run.traceDir, "usability.json"),
      JSON.stringify(usability, null, 2),
      "utf8",
    );
  } catch (err) {
    console.warn(
      `dcc-worker: could not write usability.json for ${job.agentRunId ?? "job"}:`,
      err instanceof Error ? err.message : err,
    );
  }

  return usability;
}
