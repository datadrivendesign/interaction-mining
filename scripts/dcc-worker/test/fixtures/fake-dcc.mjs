// Stands in for `dcc run` in tests: writes the trace folder a real run
// leaves behind, one step at a time like dcc does (record.json and a
// screenshot per step, a pause between steps), then result.json, and exits.
// FAKE_DCC_STEP_MS sets the pause (default 400 ms).
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const traceDir = args[args.indexOf("--trace-dir") + 1];
const goal = args[args.indexOf("--goal") + 1];
const pauseMs = Number(process.env.FAKE_DCC_STEP_MS ?? 400);
const png = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

const steps = [0, 1].map((step) => ({
  step,
  reason: `step ${step} of "${goal}"`,
  reflection: "",
  action:
    step === 0
      ? { type: "tap", target: { index: 3 } }
      : { type: "done", status: "success" },
  latencyMs: 100 + step,
  capturedAt: new Date(Date.UTC(2026, 11, 15, 12, 0, step)).toISOString(),
}));
for (const record of steps) {
  const dir = path.join(
    traceDir,
    "steps",
    String(record.step).padStart(4, "0"),
  );
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "screenshot.png"), png);
  // dcc also keeps fields the page never shows; they must not be reported.
  await writeFile(
    path.join(dir, "record.json"),
    JSON.stringify({ ...record, answer: "a private reply" }),
  );
  await new Promise((resolve) => setTimeout(resolve, pauseMs));
}
await writeFile(
  path.join(traceDir, "result.json"),
  JSON.stringify({ status: "success", steps, findings: ["fake finding"] }),
);
