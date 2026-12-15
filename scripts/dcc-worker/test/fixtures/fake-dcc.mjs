// Stands in for `dcc run` in tests: writes the trace folder a real run
// leaves behind (result.json and one screenshot per step), then exits.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const args = process.argv.slice(2);
const traceDir = args[args.indexOf("--trace-dir") + 1];
const goal = args[args.indexOf("--goal") + 1];
const png = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
]);

const steps = [0, 1].map((step) => ({
  step,
  reason: `step ${step} of "${goal}"`,
  action:
    step === 0
      ? { type: "tap", target: { index: 3 } }
      : { type: "done", status: "success" },
}));
for (const { step } of steps) {
  const dir = path.join(traceDir, "steps", String(step).padStart(4, "0"));
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "screenshot.png"), png);
}
await writeFile(
  path.join(traceDir, "result.json"),
  JSON.stringify({ status: "success", steps, findings: ["fake finding"] }),
);
