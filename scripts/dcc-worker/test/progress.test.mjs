import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { WorkerApiError } from "../api.mjs";
import {
  MAX_STEP_TEXT,
  MAX_UPLOAD_TRIES,
  createProgressReporter,
  readStepRecords,
  toProgressStep,
} from "../progress.mjs";

const job = {
  agentRunId: "64b7f0c2a1b2c3d4e5f60718",
  leaseId: "0b6c3f0e-9a52-4d0a-8e47-0c9a1f6a2b3c",
};
const record = (step, over = {}) => ({
  step,
  reason: `reason ${step}`,
  reflection: "",
  action: { type: "click", target: { index: step } },
  latencyMs: 900,
  capturedAt: "2026-12-15T12:00:00.000Z",
  ...over,
});

test("toProgressStep keeps the page's fields and drops the rest", () => {
  const step = toProgressStep(
    record(2, {
      answer: "my email is x@y.z",
      groundingNote: "n",
      effect: "changed",
      reason: "r".repeat(MAX_STEP_TEXT + 10),
    }),
    9,
  );
  assert.deepEqual(Object.keys(step).sort(), [
    "action",
    "capturedAt",
    "latencyMs",
    "reason",
    "reflection",
    "step",
  ]);
  assert.equal(step.step, 2);
  assert.equal(step.reason.length, MAX_STEP_TEXT);
  // The folder's number when the record has none.
  assert.equal(toProgressStep({ action: { type: "done" } }, 7).step, 7);
  // Unusable records.
  assert.equal(toProgressStep({ step: 1 }, 1), null);
  assert.equal(toProgressStep({ action: {} }, 1), null);
  assert.equal(toProgressStep(null, 1), null);
});

test("readStepRecords reads finished steps in order and skips the rest", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "progress-"));
  try {
    assert.deepEqual(await readStepRecords(dir), []);
    const write = async (name, text) => {
      await mkdir(path.join(dir, "steps", name), { recursive: true });
      if (text !== null)
        await writeFile(path.join(dir, "steps", name, "record.json"), text);
    };
    await write("0001", JSON.stringify(record(1)));
    await write("0000", JSON.stringify(record(0)));
    await write("0002", null); // dcc has not written it yet
    await write("0003", "{not json");
    await write("notes", JSON.stringify(record(9)));
    assert.deepEqual(
      (await readStepRecords(dir)).map((s) => s.step),
      [0, 1],
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/** A reporter over a fake step list; tick by calling flush(). */
function setup(progress) {
  const calls = [];
  const logs = [];
  let steps = [];
  const reporter = createProgressReporter({
    api: {
      progress: async (...args) => {
        calls.push(args);
        return typeof progress === "function" ? progress(calls.length) : true;
      },
    },
    job,
    log: (line) => logs.push(line),
    intervalMs: 60_000, // the tests drive it through flush()
    read: async () => steps,
  });
  reporter.start("/trace");
  return {
    reporter,
    calls,
    logs,
    set: (next) => {
      steps = next;
    },
  };
}

test("the reporter sends the whole list, and only when it changed", async () => {
  const { reporter, calls, set } = setup();
  await reporter.flush(); // nothing written yet: nothing sent
  assert.equal(calls.length, 0);
  set([toProgressStep(record(0), 0)]);
  await reporter.flush();
  await reporter.flush(); // unchanged: not sent again
  set([toProgressStep(record(0), 0), toProgressStep(record(1), 1)]);
  await reporter.flush();
  // A record rewritten in place (dcc adds a step's effect later) counts.
  set([
    toProgressStep(record(0, { reason: "edited" }), 0),
    toProgressStep(record(1), 1),
  ]);
  await reporter.flush();
  assert.deepEqual(
    calls.map(([id, lease, steps]) => [id, lease, steps.length]),
    [
      [job.agentRunId, job.leaseId, 1],
      [job.agentRunId, job.leaseId, 2],
      [job.agentRunId, job.leaseId, 2],
    ],
  );
  reporter.stop();
});

test("a lost lease or an app without the route stops the reporter", async () => {
  for (const answer of [false, null]) {
    const { reporter, calls, set } = setup(() => answer);
    set([toProgressStep(record(0), 0)]);
    await reporter.flush();
    set([toProgressStep(record(0), 0), toProgressStep(record(1), 1)]);
    await reporter.flush();
    assert.equal(calls.length, 1, `answer ${answer}`);
  }
});

test("network trouble is retried next time and logged once; a refusal stops it", async () => {
  const flaky = setup((n) => {
    if (n <= 2) throw new WorkerApiError("progress: no response", null);
    return true;
  });
  flaky.set([toProgressStep(record(0), 0)]);
  await flaky.reporter.flush();
  await flaky.reporter.flush();
  await flaky.reporter.flush();
  assert.equal(flaky.calls.length, 3);
  assert.equal(flaky.logs.length, 1);
  assert.match(flaky.logs[0], /will retry/);

  const refused = setup(() => {
    throw new WorkerApiError("progress responded 400", 400);
  });
  refused.set([toProgressStep(record(0), 0)]);
  await refused.reporter.flush();
  refused.set([toProgressStep(record(0), 0), toProgressStep(record(1), 1)]);
  await refused.reporter.flush();
  assert.equal(refused.calls.length, 1);
  assert.match(refused.logs[0], /progress updates stopped/);
});

test("an API without progress (an older fake or client) leaves the run alone", async () => {
  const reporter = createProgressReporter({
    api: {},
    job,
    log: () => {},
    read: async () => [toProgressStep(record(0), 0)],
  });
  reporter.start("/trace");
  await reporter.flush();
  reporter.stop();
});

/** A reporter with screenshot uploads; steps and PNGs are set by the test. */
function setupUploads({ uploadUrls, putScreenshot } = {}) {
  const calls = [];
  const logs = [];
  const shots = new Map();
  let steps = [];
  const api = {
    progress: async (...args) => {
      calls.push(["progress", ...args]);
      return true;
    },
    uploadUrls: async (id, lease, wanted) => {
      calls.push(["uploadUrls", wanted]);
      if (uploadUrls) return uploadUrls(wanted);
      return wanted.map(({ step }) => ({
        step,
        key: `agent-runs/${id}/steps/${step}.png`,
        url: `https://signed.example/${step}?X-Amz-Signature=secret`,
      }));
    },
    putScreenshot: async (url, bytes) => {
      calls.push(["putScreenshot", url, bytes.length]);
      if (putScreenshot) return putScreenshot(url);
    },
  };
  const reporter = createProgressReporter({
    api,
    job,
    log: (line) => logs.push(line),
    intervalMs: 60_000,
    read: async () => steps,
    readScreenshot: async (_dir, step) => shots.get(step) ?? null,
  });
  reporter.start("/trace");
  return {
    reporter,
    calls,
    logs,
    setSteps: (n) => {
      steps = Array.from({ length: n }, (_, i) => toProgressStep(record(i), i));
    },
    shot: (step, size = 5) => shots.set(step, Buffer.alloc(size, 1)),
    sent: () => calls.filter((c) => c[0] === "progress").at(-1)[3],
    count: (name) => calls.filter((c) => c[0] === name).length,
  };
}

test("each new step's screenshot is uploaded once and its key reported", async () => {
  const t = setupUploads();
  t.setSteps(1);
  t.shot(0);
  await t.reporter.flush();
  assert.deepEqual(
    t.sent().map((s) => s.screenshotKey),
    [`agent-runs/${job.agentRunId}/steps/0.png`],
  );
  t.setSteps(2);
  t.shot(1, 7);
  await t.reporter.flush();
  await t.reporter.flush();
  // Step 0 is not uploaded again; step 1 is, with its real size declared.
  assert.equal(t.count("putScreenshot"), 2);
  assert.deepEqual(t.calls.filter((c) => c[0] === "uploadUrls")[1][1], [
    { step: 1, bytes: 7 },
  ]);
  assert.deepEqual(
    t.sent().map((s) => s.screenshotKey),
    [0, 1].map((n) => `agent-runs/${job.agentRunId}/steps/${n}.png`),
  );
  assert.deepEqual(
    [...t.reporter.uploaded()],
    [0, 1].map((n) => [n, `agent-runs/${job.agentRunId}/steps/${n}.png`]),
  );
});

test("a step without its screenshot yet is reported without a key", async () => {
  const t = setupUploads();
  t.setSteps(1);
  await t.reporter.flush();
  assert.equal(t.count("uploadUrls"), 0);
  assert.equal(t.sent()[0].screenshotKey, undefined);
});

test("a failed upload is retried a few times, logged once, and never logs the link", async () => {
  const t = setupUploads({
    putScreenshot: () => {
      throw new WorkerApiError("screenshot upload responded 403", 403);
    },
  });
  t.setSteps(1);
  t.shot(0);
  for (let i = 0; i < MAX_UPLOAD_TRIES + 2; i++) await t.reporter.flush();
  assert.equal(t.count("putScreenshot"), MAX_UPLOAD_TRIES);
  assert.equal(t.logs.length, 1);
  assert.ok(!t.logs[0].includes("signed.example"));
  // The step itself is still reported, without a key.
  assert.equal(t.count("progress"), 1);
  assert.equal(t.sent()[0].screenshotKey, undefined);
  assert.equal(t.reporter.uploaded().size, 0);
});

test("a lost lease at upload-urls stops the reporter", async () => {
  const t = setupUploads({ uploadUrls: () => null });
  t.setSteps(1);
  t.shot(0);
  await t.reporter.flush();
  t.setSteps(2);
  t.shot(1);
  await t.reporter.flush();
  assert.equal(t.count("uploadUrls"), 1);
  assert.equal(t.count("progress"), 0);
});

test("a refused lease tells the job at once; an app without the route does not", async () => {
  const lost = [];
  const make = (api) => {
    const r = createProgressReporter({
      api,
      job,
      log: () => {},
      intervalMs: 60_000,
      read: async () => [toProgressStep(record(0), 0)],
      readScreenshot: async () => Buffer.alloc(3, 1),
      onLeaseLost: () => lost.push(api.name),
    });
    r.start("/trace");
    return r;
  };
  await make({ name: "progress 409", progress: async () => false }).flush();
  await make({ name: "no route", progress: async () => null }).flush();
  await make({
    name: "upload-urls 409",
    progress: async () => true,
    uploadUrls: async () => null,
    putScreenshot: async () => {},
  }).flush();
  assert.deepEqual(lost, ["progress 409", "upload-urls 409"]);
});
