import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";

// The Ollama model the qwen brain uses when DCC_BRAIN_MODEL is unset.
export const DEFAULT_BRAIN_MODEL = "qwen3.8:27b";

/**
 * @typedef {{kind: "web"} | {kind: "ios", udid: string, wdaUrl: string}} RunTarget
 */

/**
 * The `dcc run` argument list for one job. A web target drives the URL in a
 * browser; an iOS target drives whatever is on the lab phone's screen over
 * WebDriverAgent (the caller launches the app first — see ios-runner.mjs).
 * @param {{agentRunId: string, targetInput: string, description: string}} job
 * @param {{dccCliPath: string, maxSteps?: number, maxMs?: number, model?: string, target?: RunTarget}} opts
 * @param {string} traceDir
 * @returns {string[]}
 */
export function buildRunArgs(job, opts, traceDir) {
  const maxSteps = opts.maxSteps ?? 12;
  const maxMs = opts.maxMs ?? 600000;
  const model = opts.model ?? DEFAULT_BRAIN_MODEL;
  const target = opts.target ?? { kind: "web" };
  const where =
    target.kind === "ios"
      ? ["--target", `ios-device:${target.udid}`, "--wda-url", target.wdaUrl]
      : ["--target", "web", "--url", job.targetInput];
  // The task's app, when known: dcc tells the planner what the navigation
  // actions do inside it, relaunches it when the planner wants it back from
  // the launcher, and reads "go to the home screen" as the app's main screen.
  const app =
    target.kind === "ios" && target.app?.bundleId
      ? [
          "--app",
          target.app.bundleId,
          ...(target.app.name ? ["--app-name", target.app.name] : []),
        ]
      : [];
  return [
    opts.dccCliPath,
    "run",
    ...where,
    ...app,
    "--goal",
    job.description,
    "--brain",
    "qwen",
    "--model",
    model,
    "--trace-dir",
    traceDir,
    "--max-steps",
    String(maxSteps),
    "--max-ms",
    String(maxMs),
    // Audit every success claim against the screen (the goal's key points,
    // any unpressed Save/Done control); a rejected claim goes back to the
    // planner. The benchmark ran with this on; the agent's own "done" is the
    // most inflated signal in the traces.
    "--verify-done",
    // Nobody is watching a queued run: the agent's questions get a fixed
    // policy answer (never credentials) twice, then the run ends as needs help.
    "--auto-answer",
    String(opts.autoAnswer ?? 2),
  ];
}

/**
 * Runs `dcc run` for one agent run and resolves with its outcome, read
 * from the trace directory's result.json once the process exits.
 * @param {{agentRunId: string, targetInput: string, description: string}} job
 * @param {{
 *   dccCliPath: string,
 *   traceRoot: string,
 *   maxSteps?: number,
 *   maxMs?: number,
 *   model?: string,
 *   target?: RunTarget,
 *   spawnFn?: typeof spawn,
 *   readFileFn?: typeof readFile,
 *   signal?: AbortSignal,
 *   onTraceDir?: (traceDir: string) => void,
 * }} opts
 * @returns {Promise<{status: string, error?: string, traceDir: string, result?: Record<string, unknown>}>}
 */
export async function runJob(job, opts) {
  const spawnFn = opts.spawnFn ?? spawn;
  const readFileFn = opts.readFileFn ?? readFile;
  const traceDir = path.join(
    opts.traceRoot,
    `run-${job.agentRunId}-${Date.now()}`,
  );

  const args = buildRunArgs(job, opts, traceDir);
  // Lets the caller watch the steps dcc writes there while it runs.
  opts.onTraceDir?.(traceDir);

  // dcc's stderr still reaches the worker log; its tail is kept to explain a
  // run that ends before writing result.json (an option dcc refused, a crash).
  let stderrTail = "";
  const exitCode = await new Promise((resolve) => {
    // An aborted signal (the worker lost its lease or is shutting down) kills
    // dcc; whatever it wrote so far stays in traceDir.
    const child = spawnFn("node", args, {
      stdio: ["inherit", "inherit", "pipe"],
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    child.stderr?.on("data", (chunk) => {
      process.stderr.write(chunk);
      stderrTail = (stderrTail + chunk.toString()).slice(-2000);
    });
    child.on("exit", (code) => resolve(code));
    child.on("error", () => resolve(null));
  });

  try {
    const raw = await readFileFn(path.join(traceDir, "result.json"), "utf8");
    const result = JSON.parse(raw);
    if (typeof result.status !== "string") {
      return { status: "error", error: "result.json missing status", traceDir };
    }

    if (Array.isArray(result.steps)) {
      for (let i = 0; i < result.steps.length; i++) {
        const step = result.steps[i];
        if (!step || typeof step !== "object") continue;
        const stepNum = typeof step.step === "number" ? step.step : i;
        const candidatePaths = [
          path.join(
            traceDir,
            "steps",
            String(stepNum).padStart(4, "0"),
            "screenshot.png",
          ),
          path.join(traceDir, "steps", String(stepNum), "screenshot.png"),
          path.join(
            traceDir,
            "steps",
            String(i).padStart(4, "0"),
            "screenshot.png",
          ),
          path.join(traceDir, "steps", `${stepNum}.png`),
        ];

        for (const candidatePath of candidatePaths) {
          try {
            const data = await readFileFn(candidatePath);
            step.screenshotBase64 = Buffer.isBuffer(data)
              ? data.toString("base64")
              : typeof data === "string"
                ? Buffer.from(data).toString("base64")
                : Buffer.from(String(data)).toString("base64");
            break;
          } catch {
            // try next candidate
          }
        }
      }
    }

    return {
      status: result.status,
      ...(typeof result.error === "string" ? { error: result.error } : {}),
      traceDir,
      result,
    };
  } catch (err) {
    const said = stderrTail
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "")
      .slice(-3)
      .join(" / ");
    return {
      status: "error",
      error:
        exitCode !== 0 && said !== ""
          ? `dcc exited ${exitCode ?? "abnormally"} without a result: ${said}`
          : `failed to read result.json: ${err instanceof Error ? err.message : String(err)}`,
      traceDir,
    };
  }
}
