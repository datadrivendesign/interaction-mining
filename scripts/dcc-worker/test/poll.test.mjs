import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { WorkerApiError } from "../api.mjs";
import { runJob } from "../job-runner.mjs";
import {
  MAX_RESULT_BYTES,
  processJob,
  runWorkerLoop,
  toOutcome,
  uploadScreenshots,
  withRetry,
} from "../poll.mjs";

const RUN = "64b7f0c2a1b2c3d4e5f60718";
const job = {
  agentRunId: RUN,
  leaseId: "0b6c3f0e-9a52-4d0a-8e47-0c9a1f6a2b3c",
  attempt: 1,
  targetInput: "https://example.com",
  description: "Find the pricing page",
};
const noSleep = async () => {};
const png = (n) => Buffer.from([0x89, 0x50, 0x4e, 0x47, n]).toString("base64");

/** A fake worker API that records calls; override any method per test. */
function fakeApi(over = {}) {
  const calls = [];
  const record =
    (name, value) =>
    async (...args) => {
      calls.push([name, ...args]);
      return typeof value === "function" ? value(...args) : value;
    };
  return {
    calls,
    claim: record("claim", null),
    heartbeat: record("heartbeat", true),
    release: record("release", true),
    complete: record("complete", true),
    uploadUrls: record("uploadUrls", (_id, _lease, shots) =>
      shots.map(({ step }) => ({
        step,
        key: `agent-runs/${RUN}/steps/${step}.png`,
        url: `https://signed.example/${step}`,
      })),
    ),
    putScreenshot: record("putScreenshot", undefined),
    progress: record("progress", true),
    ...over,
  };
}

function deps(api, runAndAssess, over = {}) {
  return {
    api,
    runAndAssess,
    ios: false,
    sleep: noSleep,
    log: () => {},
    ...over,
  };
}

test("toOutcome passes dcc verdicts through and maps anything else to error", () => {
  assert.equal(toOutcome("needs_help"), "needs_help");
  assert.equal(toOutcome("weird"), "error");
});

test("withRetry retries network trouble and 5xx, never a 4xx", async () => {
  let n = 0;
  const flaky = async () => {
    n++;
    if (n < 3) throw new WorkerApiError("down", 503);
    return "ok";
  };
  assert.equal(await withRetry(flaky, { sleep: noSleep }), "ok");
  assert.equal(n, 3);

  let m = 0;
  const refused = async () => {
    m++;
    throw new WorkerApiError("bad", 400);
  };
  await assert.rejects(withRetry(refused, { sleep: noSleep }), /bad/);
  assert.equal(m, 1);
});

test("uploadScreenshots swaps images for keys and keeps steps without one", async () => {
  const api = fakeApi();
  const steps = await uploadScreenshots(
    job,
    [
      { step: 0, screenshotBase64: png(1) },
      { step: 1 },
      { screenshotBase64: png(3) },
    ],
    deps(api),
  );
  assert.deepEqual(steps, [
    { step: 0, screenshotKey: `agent-runs/${RUN}/steps/0.png` },
    { step: 1 },
    { step: 2, screenshotKey: `agent-runs/${RUN}/steps/2.png` },
  ]);
  const asked = api.calls.find((c) => c[0] === "uploadUrls")[3];
  assert.deepEqual(asked, [
    { step: 0, bytes: 5 },
    { step: 2, bytes: 5 },
  ]);
  assert.ok(steps.every((s) => !("screenshotBase64" in s)));
});

test("uploadScreenshots reuses keys uploaded during the run", async () => {
  const api = fakeApi();
  const steps = await uploadScreenshots(
    job,
    [
      { step: 0, screenshotBase64: png(0) },
      { step: 1, screenshotBase64: png(1) },
    ],
    deps(api, null),
    new Map([[0, `agent-runs/${RUN}/steps/0.png`]]),
  );
  assert.deepEqual(
    steps.map((s) => s.screenshotKey),
    [`agent-runs/${RUN}/steps/0.png`, `agent-runs/${RUN}/steps/1.png`],
  );
  assert.ok(!JSON.stringify(steps).includes("screenshotBase64"));
  const [, , , wanted] = api.calls.find((c) => c[0] === "uploadUrls");
  assert.deepEqual(
    wanted.map((w) => w.step),
    [1],
  );
  assert.equal(api.calls.filter((c) => c[0] === "putScreenshot").length, 1);
});

test("a failed screenshot upload drops that key, not the run", async () => {
  const api = fakeApi({
    putScreenshot: async () => {
      throw new WorkerApiError("screenshot upload responded 403", 403);
    },
  });
  const steps = await uploadScreenshots(
    job,
    [{ step: 0, screenshotBase64: png(1) }],
    deps(api),
  );
  assert.deepEqual(steps, [{ step: 0 }]);
});

test("processJob completes a run with its outcome, trace folder and keyed steps", async () => {
  const api = fakeApi();
  const outcome = await processJob(
    job,
    deps(api, async () => ({
      status: "success",
      traceDir: "/traces/run-x",
      result: {
        status: "success",
        steps: [{ step: 0, screenshotBase64: png(1) }],
      },
    })),
  );
  assert.equal(outcome, "completed");
  const [, id, body] = api.calls.find((c) => c[0] === "complete");
  assert.equal(id, RUN);
  assert.equal(body.leaseId, job.leaseId);
  assert.equal(body.outcome, "success");
  assert.equal(body.workerTraceDir, "/traces/run-x");
  assert.deepEqual(body.result.steps, [
    { step: 0, screenshotKey: `agent-runs/${RUN}/steps/0.png` },
  ]);
});

test("processJob refuses a private or Play Store target without running it", async () => {
  const api = fakeApi();
  let ran = false;
  const outcome = await processJob(
    { ...job, targetInput: "http://10.0.0.5/admin" },
    deps(api, async () => {
      ran = true;
      return { status: "success" };
    }),
  );
  assert.equal(outcome, "completed");
  assert.equal(ran, false);
  const [, , body] = api.calls.find((c) => c[0] === "complete");
  assert.equal(body.outcome, "error");
  assert.match(body.error, /cannot be run/);
});

test("processJob puts the run back when the phone is busy", async () => {
  const api = fakeApi();
  const outcome = await processJob(
    { ...job, targetInput: "com.spotify.client" },
    deps(
      api,
      async () => ({
        status: "error",
        error: "the lab phone is reserved",
        busy: true,
      }),
      {
        ios: true,
      },
    ),
  );
  assert.equal(outcome, "released");
  assert.equal(
    api.calls.find((c) => c[0] === "release")[3],
    "the lab phone is reserved",
  );
  assert.equal(
    api.calls.find((c) => c[0] === "complete"),
    undefined,
  );
});

test("a lost lease stops dcc and nothing is reported", async () => {
  const api = fakeApi({ heartbeat: async () => false });
  let aborted = false;
  const outcome = await processJob(
    job,
    deps(
      api,
      (_job, { signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            resolve({ status: "error", traceDir: "/traces/run-x" });
          });
        }),
      { heartbeatMs: 5 },
    ),
  );
  assert.equal(outcome, "lease_lost");
  assert.equal(aborted, true);
  assert.equal(
    api.calls.find((c) => c[0] === "complete"),
    undefined,
  );
});

test("a run stopped from the app stops dcc at the next progress call, before any heartbeat", async () => {
  const traceDir = await mkdtemp(path.join(os.tmpdir(), "stopped-"));
  try {
    await mkdir(path.join(traceDir, "steps", "0000"), { recursive: true });
    await writeFile(
      path.join(traceDir, "steps", "0000", "record.json"),
      JSON.stringify({ step: 0, action: { type: "click" } }),
    );
    const api = fakeApi({ progress: async () => false });
    const started = Date.now();
    const outcome = await processJob(
      job,
      deps(
        api,
        (_j, { signal, onTraceDir }) =>
          new Promise((resolve, reject) => {
            onTraceDir(traceDir);
            const t = setTimeout(
              () => reject(new Error("dcc was not stopped")),
              3000,
            );
            signal.addEventListener("abort", () => {
              clearTimeout(t);
              resolve({ status: "error", error: "aborted", traceDir });
            });
          }),
        { progressMs: 20, heartbeatMs: 60_000 },
      ),
    );
    assert.equal(outcome, "lease_lost");
    assert.ok(Date.now() - started < 1000);
    assert.equal(api.calls.filter((c) => c[0] === "heartbeat").length, 0);
    assert.equal(api.calls.filter((c) => c[0] === "complete").length, 0);
  } finally {
    await rm(traceDir, { recursive: true, force: true });
  }
});

test("shutting down mid-run stops dcc and releases the run", async () => {
  const api = fakeApi();
  const shutdown = new AbortController();
  const outcome = await processJob(
    job,
    deps(
      api,
      (_job, { signal }) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve({ status: "error" }));
          shutdown.abort();
        }),
      { shutdown: shutdown.signal },
    ),
  );
  assert.equal(outcome, "released");
  assert.match(api.calls.find((c) => c[0] === "release")[3], /shutting down/);
});

test("a trace too large to send is completed without it, pointing at the local copy", async () => {
  const api = fakeApi();
  const huge = "x".repeat(MAX_RESULT_BYTES);
  await processJob(
    job,
    deps(api, async () => ({
      status: "success",
      traceDir: "/traces/run-x",
      result: { status: "success", steps: [{ step: 0, reason: huge }] },
    })),
  );
  const [, , body] = api.calls.find((c) => c[0] === "complete");
  assert.equal(body.result, undefined);
  assert.match(body.error, /kept on the lab Mac at \/traces\/run-x/);
});

test("the loop idles on 204, backs off on errors and stops on shutdown", async () => {
  const shutdown = new AbortController();
  const sleeps = [];
  let claims = 0;
  const api = fakeApi({
    claim: async () => {
      claims++;
      if (claims === 1) throw new WorkerApiError("down", 502);
      if (claims === 3) shutdown.abort();
      return null;
    },
  });
  await runWorkerLoop(
    deps(api, async () => ({ status: "success" }), {
      shutdown: shutdown.signal,
      sleep: async (ms) => sleeps.push(ms),
    }),
  );
  assert.equal(claims, 3);
  assert.deepEqual(sleeps, [5_000, 10_000, 10_000]);
});

test("the loop hands a run back while the brain is down, and runs it once it answers", async () => {
  const shutdown = new AbortController();
  const sleeps = [];
  const lines = [];
  const health = [
    { ok: false, why: "it answered with no text" },
    { ok: false, why: "HTTP 500" },
    { ok: true },
  ];
  let claims = 0;
  let ran = 0;
  const api = fakeApi({
    claim: async () => {
      claims++;
      if (claims === 4) {
        shutdown.abort();
        return null;
      }
      return job;
    },
  });
  await runWorkerLoop(
    deps(
      api,
      async () => {
        ran++;
        return { status: "success" };
      },
      {
        shutdown: shutdown.signal,
        sleep: async (ms) => sleeps.push(ms),
        log: (line) => lines.push(line),
        checkBrain: async () => health.shift(),
      },
    ),
  );
  const releases = api.calls.filter((c) => c[0] === "release");
  assert.equal(releases.length, 2);
  assert.match(
    releases[0][3],
    /model server is not answering \(it answered with no text\)/,
  );
  assert.deepEqual(sleeps.slice(0, 2), [30_000, 60_000]);
  assert.ok(lines.some((l) => /brain down, handing the run back/.test(l)));
  assert.ok(lines.some((l) => /brain still down/.test(l)));
  assert.ok(lines.includes("brain answering again"));
  assert.equal(ran, 1);
});

test("an idle worker never probes the brain", async () => {
  const shutdown = new AbortController();
  let claims = 0;
  let probes = 0;
  const api = fakeApi({
    claim: async () => {
      if (++claims === 3) shutdown.abort();
      return null;
    },
  });
  await runWorkerLoop(
    deps(api, async () => ({ status: "success" }), {
      shutdown: shutdown.signal,
      checkBrain: async () => (probes++, { ok: true }),
    }),
  );
  assert.equal(probes, 0);
});

test("end to end: a real dcc process (faked) runs, uploads and completes; the trace stays on disk", async () => {
  const traceRoot = await mkdtemp(path.join(os.tmpdir(), "dcc-worker-test-"));
  try {
    const fakeDcc = fileURLToPath(
      new URL("./fixtures/fake-dcc.mjs", import.meta.url),
    );
    const api = fakeApi();
    const outcome = await processJob(
      job,
      deps(
        api,
        (j, { signal, onTraceDir, onRunEnd }) =>
          runJob(j, {
            dccCliPath: fakeDcc,
            traceRoot,
            signal,
            onTraceDir,
          }).then(async (run) => {
            await onRunEnd?.();
            return run;
          }),
        { progressMs: 50 },
      ),
    );
    assert.equal(outcome, "completed");

    // Live progress: step 0 alone while dcc was still on step 1, then both,
    // all before the completion; never the record's private fields.
    const progress = api.calls.filter((c) => c[0] === "progress");
    const counts = progress.map(([, , , steps]) => steps.length);
    assert.ok(counts.includes(1), `progress step counts: ${counts}`);
    assert.equal(counts.at(-1), 2);
    assert.ok(
      api.calls.findIndex((c) => c[0] === "progress") <
        api.calls.findIndex((c) => c[0] === "complete"),
    );
    assert.ok(!JSON.stringify(progress).includes("a private reply"));
    assert.equal(progress.at(-1)[2], job.leaseId);
    // Screenshots went up live and were not uploaded again at the end.
    assert.deepEqual(
      progress.at(-1)[3].map((s) => s.screenshotKey),
      [`agent-runs/${RUN}/steps/0.png`, `agent-runs/${RUN}/steps/1.png`],
    );

    const puts = api.calls.filter((c) => c[0] === "putScreenshot");
    assert.equal(puts.length, 2);
    const [, , body] = api.calls.find((c) => c[0] === "complete");
    assert.equal(body.outcome, "success");
    assert.deepEqual(
      body.result.steps.map((s) => s.screenshotKey),
      [`agent-runs/${RUN}/steps/0.png`, `agent-runs/${RUN}/steps/1.png`],
    );
    assert.ok(!JSON.stringify(body).includes("screenshotBase64"));

    // The local backup: result.json and the screenshots are still there.
    assert.ok(body.workerTraceDir.startsWith(traceRoot));
    const kept = JSON.parse(
      await readFile(path.join(body.workerTraceDir, "result.json"), "utf8"),
    );
    assert.equal(kept.status, "success");
    await stat(
      path.join(body.workerTraceDir, "steps", "0001", "screenshot.png"),
    );
  } finally {
    await rm(traceRoot, { recursive: true, force: true });
  }
});
