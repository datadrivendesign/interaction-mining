import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {
  assessUsability,
  buildJudgeInput,
  computeMetrics,
  judgeUsability,
  lostness,
  normalizeJudgeOutput,
  readStepArtifacts,
  selectImageSteps,
} from "../usability.mjs";

// A four-step trace: type on screen A (A stays A: dead), click to B, click
// back to A (backtrack), done on A.
const STEPS = [
  {
    step: 0,
    reason: "type the query",
    action: { type: "type", text: "lewis", target: { by: "index", index: 3 } },
    latencyMs: 1000,
    capturedAt: "2026-09-04T04:37:40.000Z",
  },
  {
    step: 1,
    reason: "submit",
    action: { type: "click", target: { by: "index", index: 4 } },
    latencyMs: 2000,
    capturedAt: "2026-09-04T04:37:50.000Z",
  },
  {
    step: 2,
    reason: "go back",
    action: { type: "click", target: { by: "index", index: 1 } },
    latencyMs: 3000,
    capturedAt: "2026-09-04T04:38:00.000Z",
  },
  {
    step: 3,
    reason: "finished",
    action: { type: "done", status: "success", reason: "article shown" },
    latencyMs: 500,
    capturedAt: "2026-09-04T04:38:10.000Z",
  },
];

const FRAMES = {
  "0000": { locator: "https://a.test/", semanticTree: ["A"] },
  "0001": { locator: "https://a.test/", semanticTree: ["A"] },
  "0002": { locator: "https://b.test/", semanticTree: ["B"] },
  "0003": { locator: "https://a.test/", semanticTree: ["A"] },
};

function fakeReadFile({ withScreenshots = true, executionFailAt = [] } = {}) {
  return async (filePath, encoding) => {
    const parts = filePath.split(path.sep);
    const base = parts[parts.length - 1];
    const stepLabel = parts[parts.length - 2];
    if (base === "session.json") {
      return JSON.stringify({
        startedAt: "2026-09-04T04:37:30.000Z",
        provenance: { platform: "web" },
      });
    }
    if (base === "frame.json" && FRAMES[stepLabel]) {
      return JSON.stringify(FRAMES[stepLabel]);
    }
    if (base === "execution.json") {
      if (stepLabel === "0003") throw new Error("ENOENT");
      return JSON.stringify({ success: !executionFailAt.includes(stepLabel) });
    }
    if (base === "screenshot.png") {
      if (!withScreenshots) throw new Error("ENOENT");
      assert.equal(encoding, undefined);
      return Buffer.from(`png-${stepLabel}`);
    }
    throw new Error(`ENOENT ${filePath}`);
  };
}

test("readStepArtifacts keys screens by locator + tree and reads screenshots", async () => {
  const artifacts = await readStepArtifacts("/t", STEPS, fakeReadFile());
  assert.equal(artifacts.length, 4);
  assert.equal(artifacts[0].screenKey, artifacts[1].screenKey);
  assert.notEqual(artifacts[1].screenKey, artifacts[2].screenKey);
  assert.equal(artifacts[0].screenKey, artifacts[3].screenKey);
  assert.equal(artifacts[0].executionOk, true);
  assert.equal(artifacts[3].executionOk, null);
  assert.equal(
    artifacts[2].screenshotBase64,
    Buffer.from("png-0002").toString("base64"),
  );
});

test("readStepArtifacts prefers the screenshotBase64 already on the step", async () => {
  const steps = STEPS.map((s) => ({ ...s, screenshotBase64: "AAA=" }));
  const artifacts = await readStepArtifacts(
    "/t",
    steps,
    fakeReadFile({ withScreenshots: false }),
  );
  assert.ok(artifacts.every((a) => a.screenshotBase64 === "AAA="));
});

test("computeMetrics counts dead actions, backtracks, repeats and failures", async () => {
  const artifacts = await readStepArtifacts(
    "/t",
    STEPS,
    fakeReadFile({ executionFailAt: ["0001"] }),
  );
  const metrics = computeMetrics({
    status: "success",
    steps: STEPS,
    artifacts,
    session: { startedAt: "2026-09-04T04:37:30.000Z" },
    findings: ["slow page"],
  });
  assert.equal(metrics.completed, true);
  assert.equal(metrics.stepCount, 4);
  assert.equal(metrics.actionCount, 3);
  assert.equal(metrics.screensVisited, 4);
  assert.equal(metrics.distinctScreens, 2);
  assert.equal(metrics.deadActions, 1); // typing left screen A as A
  assert.equal(metrics.backtracks, 1); // step 3 returned to A
  assert.equal(metrics.repeatedActions, 0);
  assert.equal(metrics.executionFailures, 1);
  assert.equal(metrics.findingsCount, 1);
  assert.equal(metrics.thinkMs, 6500);
  // last frame captured 40 s after start, plus that step's 500 ms of thinking
  assert.equal(metrics.durationMs, 40_500);
  assert.equal(metrics.claimedStatus, "success");
  assert.equal(metrics.claimReason, "article shown");
});

test("computeMetrics flags identical consecutive actions and falls back to think time", () => {
  const steps = [
    { step: 0, action: { type: "scroll", direction: "down" }, latencyMs: 100 },
    { step: 1, action: { type: "scroll", direction: "down" }, latencyMs: 100 },
    { step: 2, action: { type: "done", status: "infeasible" }, latencyMs: 100 },
  ];
  const artifacts = [
    { screenKey: "x#1" },
    { screenKey: "x#1" },
    { screenKey: "x#1" },
  ];
  const metrics = computeMetrics({
    status: "infeasible",
    steps,
    artifacts,
    session: null,
  });
  assert.equal(metrics.repeatedActions, 1);
  assert.equal(metrics.deadActions, 2);
  assert.equal(metrics.durationMs, 300);
  assert.equal(metrics.completed, false);
});

test("lostness follows Smith's formula and is null without inputs", () => {
  // N=2 distinct of S=4 visited, R=2 needed: sqrt((0.5-1)^2 + 0) = 0.5
  assert.equal(lostness(2, 4, 2), 0.5);
  assert.equal(lostness(3, 3, 3), 0);
  assert.equal(lostness(0, 4, 2), null);
  assert.equal(lostness(2, 4, null), null);
});

test("selectImageSteps keeps first and last and spreads the rest", () => {
  assert.deepEqual(selectImageSteps(3, 16), [0, 1, 2]);
  const chosen = selectImageSteps(30, 5);
  assert.equal(chosen.length, 5);
  assert.equal(chosen[0], 0);
  assert.equal(chosen[chosen.length - 1], 29);
});

test("buildJudgeInput lists every step, maps images, and marks dead steps", async () => {
  const artifacts = await readStepArtifacts("/t", STEPS, fakeReadFile());
  const metrics = computeMetrics({
    status: "success",
    steps: STEPS,
    artifacts,
    session: null,
  });
  const { content, images } = buildJudgeInput({
    task: "look up lewis hamilton",
    target: "https://a.test/",
    platform: "web",
    status: "success",
    steps: STEPS,
    artifacts,
    metrics,
    findings: [],
  });
  assert.equal(images.length, 4);
  assert.match(content, /Task: look up lewis hamilton/);
  assert.match(
    content,
    /Step 0 \(image 1\) at https:\/\/a\.test\/: action = type text="lewis" target=#3/,
  );
  assert.match(content, /Step 0[^\n]*screen unchanged after/);
  assert.match(content, /Step 1[^\n]*screen changed after/);
  assert.match(content, /Step 3 \(image 4\)[^\n]*done status=success/);
});

test("normalizeJudgeOutput clamps, maps heuristics, sorts issues by severity", () => {
  const out = normalizeJudgeOutput({
    taskCompleted: "YES",
    easeOfUse: 11,
    minimumScreens: "2",
    minimumSteps: 0,
    obstacles: [{ step: 1, kind: "teleport", description: "stalled" }, "junk"],
    issues: [
      {
        step: 0,
        heuristic: "Visibility of system status",
        severity: 1,
        problem: "p1",
        fix: "f1",
      },
      { step: 2, heuristic: "control", severity: 9, problem: "p2", fix: "f2" },
      { heuristic: "nope", severity: "x", problem: "", fix: "" },
    ],
    strengths: ["fast", 3],
    summary: "ok",
  });
  assert.equal(out.taskCompleted, "yes");
  assert.equal(out.easeOfUse, 7);
  assert.equal(out.minimumScreens, 2);
  assert.equal(out.minimumSteps, 1);
  assert.deepEqual(out.obstacles, [
    { step: 1, kind: "other", description: "stalled" },
  ]);
  assert.equal(out.issues.length, 2);
  assert.equal(out.issues[0].severity, 4);
  assert.equal(out.issues[0].heuristic, "control");
  assert.equal(out.issues[1].heuristic, "visibility");
  assert.equal(out.issues[1].heuristicLabel, "Visibility of system status");
  assert.deepEqual(out.strengths, ["fast"]);
});

test("judgeUsability posts to Ollama with images and parses the JSON reply", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      json: async () => ({
        message: {
          content: JSON.stringify({
            taskCompleted: "partial",
            easeOfUse: 4,
            issues: [],
          }),
        },
      }),
    };
  };
  const artifacts = await readStepArtifacts("/t", STEPS, fakeReadFile());
  const metrics = computeMetrics({
    status: "success",
    steps: STEPS,
    artifacts,
    session: null,
  });
  const judge = await judgeUsability(
    {
      task: "t",
      status: "success",
      steps: STEPS,
      artifacts,
      metrics,
      findings: [],
    },
    { fetchFn, ollamaUrl: "http://ollama.test:11435/", model: "gemma4:31b" },
  );
  assert.equal(judge.taskCompleted, "partial");
  assert.equal(judge.easeOfUse, 4);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://ollama.test:11435/api/chat");
  assert.equal(calls[0].body.model, "gemma4:31b");
  assert.equal(calls[0].body.format, "json");
  assert.equal(calls[0].body.options.temperature, 0);
  assert.equal(calls[0].body.messages[1].images.length, 4);
  // No key configured: no Authorization header (a local Ollama needs none).
  assert.equal(calls[0].headers.Authorization, undefined);
});

test("judgeUsability sends the API key as a bearer token", async () => {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push(init.headers);
    return {
      ok: true,
      json: async () => ({
        message: {
          content: JSON.stringify({
            taskCompleted: "yes",
            easeOfUse: 5,
            issues: [],
          }),
        },
      }),
    };
  };
  const artifacts = await readStepArtifacts("/t", STEPS, fakeReadFile());
  const metrics = computeMetrics({
    status: "success",
    steps: STEPS,
    artifacts,
    session: null,
  });
  await judgeUsability(
    { task: "t", status: "success", steps: STEPS, artifacts, metrics },
    { fetchFn, apiKey: "k-123" },
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].Authorization, "Bearer k-123");
  assert.equal(calls[0]["Content-Type"], "application/json");
});

test("judgeUsability retries once and surfaces the last error", async () => {
  let n = 0;
  const fetchFn = async () => {
    n++;
    return { ok: false, status: 500 };
  };
  const artifacts = await readStepArtifacts("/t", STEPS, fakeReadFile());
  const metrics = computeMetrics({
    status: "success",
    steps: STEPS,
    artifacts,
    session: null,
  });
  await assert.rejects(
    judgeUsability(
      { task: "t", status: "success", steps: STEPS, artifacts, metrics },
      { fetchFn },
    ),
    /responded 500/,
  );
  assert.equal(n, 2);
});

test("assessUsability merges metrics and judge, derives lostness, writes usability.json", async () => {
  const writes = [];
  const fetchFn = async () => ({
    ok: true,
    json: async () => ({
      message: {
        content: JSON.stringify({
          taskCompleted: "yes",
          easeOfUse: 6,
          minimumScreens: 2,
          minimumSteps: 2,
          issues: [
            {
              step: 1,
              heuristic: "feedback",
              severity: 2,
              problem: "no spinner",
              fix: "show one",
            },
          ],
          summary: "fine",
        }),
      },
    }),
  });
  const usability = await assessUsability(
    {
      agentRunId: "r1",
      description: "look up",
      targetInput: "https://a.test/",
    },
    {
      status: "success",
      traceDir: "/t",
      result: { status: "success", steps: STEPS, findings: [] },
    },
    {
      fetchFn,
      readFileFn: fakeReadFile(),
      writeFileFn: async (p, data) => writes.push({ p, data }),
      now: () => new Date("2026-12-03T00:00:00.000Z"),
      model: "gemma4:31b",
    },
  );
  assert.equal(usability.version, 1);
  assert.equal(usability.assessedAt, "2026-12-03T00:00:00.000Z");
  assert.equal(usability.model, "gemma4:31b");
  assert.equal(usability.metrics.distinctScreens, 2);
  assert.equal(usability.metrics.minimumScreens, 2);
  assert.equal(usability.metrics.lostness, 0.5);
  assert.equal(usability.metrics.excessSteps, 1);
  assert.equal(usability.judge.easeOfUse, 6);
  assert.equal(usability.judge.issues[0].heuristic, "other");
  assert.equal(usability.error, undefined);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].p, path.join("/t", "usability.json"));
  assert.deepEqual(JSON.parse(writes[0].data).metrics, usability.metrics);
});

test("assessUsability keeps the metrics when the judge fails", async () => {
  const usability = await assessUsability(
    {
      agentRunId: "r1",
      description: "look up",
      targetInput: "https://a.test/",
    },
    {
      status: "budget_exhausted",
      traceDir: "/t",
      result: { status: "budget_exhausted", steps: STEPS },
    },
    {
      fetchFn: async () => {
        throw new Error("connection refused");
      },
      readFileFn: fakeReadFile(),
      writeFileFn: async () => {},
    },
  );
  assert.equal(usability.judge, null);
  assert.equal(usability.model, null);
  assert.match(usability.error, /connection refused/);
  assert.equal(usability.metrics.completed, false);
  assert.equal(usability.metrics.lostness, null);
});

test("assessUsability returns null when disabled or when there are no steps", async () => {
  const run = { status: "error", traceDir: "/t" };
  assert.equal(
    await assessUsability({ description: "x" }, run, { enabled: false }),
    null,
  );
  assert.equal(await assessUsability({ description: "x" }, run, {}), null);
  assert.equal(
    await assessUsability(
      { description: "x" },
      { ...run, result: { status: "error", steps: [] } },
      {},
    ),
    null,
  );
});

// Al Jazeera on the lab iPhone, 2026-12-03: Top Stories → Topics, then
// Topics ↔ Listen for eleven steps because a tap aimed at a half-hidden
// "Sport" row landed on the tab bar. The judge called the Topics menu
// broken; the metrics now name the loop so it can be attributed to the agent.
const LOOP_STEPS = [];
const LOOP_ARTIFACTS = [];
for (let i = 0; i < 12; i++) {
  const screen = i === 0 ? "top" : i % 2 === 1 ? "topics" : "listen";
  const index = i === 0 ? 17 : i % 2 === 1 ? 10 : 21;
  LOOP_STEPS.push({
    step: i,
    reason:
      i === 0 ? "open Topics" : i % 2 === 1 ? "tap Sport" : "back to Topics",
    action: { type: "click", target: { by: "index", index } },
    targetLabel:
      i === 0
        ? 'Other "Topics"'
        : i % 2 === 1
          ? 'Button "Sport, Manchester United crisis"'
          : 'Other "Topics"',
    latencyMs: 1000,
    capturedAt: `2026-12-04T00:4${Math.min(9, i)}:00.000Z`,
  });
  LOOP_ARTIFACTS.push({
    step: i,
    locator: "com.aljazeera.mobile",
    screenKey: `com.aljazeera.mobile#${screen}`,
    executionOk: true,
    screenshotBase64: null,
  });
}

test("computeMetrics names a back-and-forth loop between the same screens", () => {
  const metrics = computeMetrics({
    status: "budget_exhausted",
    steps: LOOP_STEPS,
    artifacts: LOOP_ARTIFACTS,
    session: null,
    findings: [],
  });
  // steps 3..11 each return to the screen of two steps earlier
  assert.equal(metrics.backAndForth, 9);
  assert.deepEqual(metrics.loop, {
    firstStep: 1,
    lastStep: 11,
    count: 9,
    actions: ["click target=#10", "click target=#21"],
  });
  assert.equal(metrics.backtracks, 9);
});

test("computeMetrics reports no loop for an ordinary backtrack", () => {
  const metrics = computeMetrics({
    status: "success",
    steps: LOOP_STEPS.slice(0, 4),
    artifacts: LOOP_ARTIFACTS.slice(0, 4),
    session: null,
    findings: [],
  });
  assert.equal(metrics.backAndForth, 1);
  assert.equal(metrics.loop, null);
});

test("buildJudgeInput tells the judge about the loop and what each tap aimed at", () => {
  const metrics = computeMetrics({
    status: "budget_exhausted",
    steps: LOOP_STEPS,
    artifacts: LOOP_ARTIFACTS,
    session: null,
    findings: [],
  });
  const { content } = buildJudgeInput({
    task: "Open the Sports section",
    target: "Al Jazeera",
    platform: "ios",
    status: "budget_exhausted",
    steps: LOOP_STEPS,
    artifacts: LOOP_ARTIFACTS,
    metrics,
    findings: [],
  });
  assert.match(
    content,
    /Pattern: steps 1–11 went back and forth between the same screens 9 times, repeating click target=#10 \/ click target=#21/,
  );
  assert.match(content, /Treat it as an agent error/);
  assert.match(
    content,
    /Step 1 \(no image\)[^\n]*aimed at Button "Sport, Manchester United crisis"/,
  );
});
