// Where a crawl's trace lives on this machine, and which file holds a step's
// screenshot. Plain helpers (no "use server"), shared by the trace loader and
// the screenshot route. A trace comes from dcc-worker: either the worker ran
// on this machine (the recorded traceDir exists), or the completion callback
// kept a copy under ~/.dcc/traces/<the worker's folder name>.
import fs from "node:fs";
import path from "node:path";

export async function findLocalTraceDir(
  crawlRequestId: string,
  recordedTraceDir?: string | null,
): Promise<string | null> {
  if (recordedTraceDir) {
    if (fs.existsSync(recordedTraceDir)) {
      return recordedTraceDir;
    }
    const baseName = path.basename(recordedTraceDir);
    const homeDir = process.env.HOME || "";
    const fromHome = path.join(homeDir, ".dcc", "traces", baseName);
    if (fs.existsSync(fromHome)) {
      return fromHome;
    }
    const fromCwd = path.join(process.cwd(), recordedTraceDir);
    if (fs.existsSync(fromCwd)) {
      return fromCwd;
    }
  }

  // Check ~/.dcc/traces for crawl-${crawlRequestId}*
  const homeDir = process.env.HOME || "";
  const dccTracesDir = path.join(homeDir, ".dcc", "traces");
  if (fs.existsSync(dccTracesDir)) {
    try {
      const entries = await fs.promises.readdir(dccTracesDir, {
        withFileTypes: true,
      });
      const matches = entries
        .filter(
          (entry) =>
            entry.isDirectory() &&
            entry.name.startsWith(`crawl-${crawlRequestId}`),
        )
        .map((entry) => path.join(dccTracesDir, entry.name));

      if (matches.length > 0) {
        matches.sort((a, b) => {
          const statA = fs.statSync(a);
          const statB = fs.statSync(b);
          return statB.mtimeMs - statA.mtimeMs;
        });
        return matches[0];
      }
    } catch (err) {
      console.warn("Failed to search ~/.dcc/traces:", err);
    }
  }

  return null;
}

/**
 * The screenshot file for a step, in the layouts dcc and dcc-worker write.
 */
export function findStepScreenshotPath(
  traceDir: string,
  stepIndex: number,
): string | null {
  const paddedIndex = String(stepIndex).padStart(4, "0");
  const unpaddedIndex = String(stepIndex);
  const candidatePaths = [
    path.join(traceDir, "steps", paddedIndex, "screenshot.png"),
    path.join(traceDir, "steps", unpaddedIndex, "screenshot.png"),
    path.join(traceDir, "steps", `step-${stepIndex}.png`),
    path.join(traceDir, "steps", `step-${paddedIndex}.png`),
    path.join(traceDir, `step-${stepIndex}.png`),
    path.join(traceDir, `step-${paddedIndex}.png`),
  ];
  for (const candidate of candidatePaths) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}
