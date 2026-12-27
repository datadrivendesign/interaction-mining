import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import path from "node:path";
import { runJob } from "../job-runner.mjs";

const TRACE_DIR_RE = (agentRunId) =>
  new RegExp(`^/traces/run-${agentRunId}-\\d+$`);

function fakeSpawn(exitImmediately = true) {
  const calls = [];
  const spawnFn = (...args) => {
    calls.push(args);
    const child = new EventEmitter();
    if (exitImmediately) {
      queueMicrotask(() => child.emit("exit", 0));
    }
    return child;
  };
  spawnFn.calls = calls;
  return spawnFn;
}

test("runJob spawns dcc with the expected args and returns the parsed result", async () => {
  const spawnFn = fakeSpawn();
  const readFileFn = async (path) => {
    assert.match(path, /run-req-1-\d+[\\/]result\.json$/);
    return JSON.stringify({ status: "success" });
  };

  const result = await runJob(
    {
      agentRunId: "req-1",
      targetInput: "https://example.com",
      description: "find pricing",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      traceRoot: "/traces",
      spawnFn,
      readFileFn,
    },
  );

  assert.equal(result.status, "success");
  assert.match(result.traceDir, TRACE_DIR_RE("req-1"));
  assert.equal(spawnFn.calls.length, 1);
  const [cmd, args] = spawnFn.calls[0];
  assert.equal(cmd, "node");
  assert.deepEqual(args, [
    "/dcc/cli/dist/cli.js",
    "run",
    "--target",
    "web",
    "--url",
    "https://example.com",
    "--goal",
    "find pricing",
    "--brain",
    "qwen",
    "--model",
    "qwen3.8:27b",
    "--trace-dir",
    result.traceDir,
    "--max-steps",
    "12",
    "--max-ms",
    "600000",
    "--verify-done",
    "--auto-answer",
    "2",
  ]);
});

test("runJob reports what dcc said when it exits before writing result.json", async () => {
  const spawnFn = (...args) => {
    const child = new EventEmitter();
    child.stderr = new EventEmitter();
    queueMicrotask(() => {
      child.stderr.emit("data", Buffer.from("run: --goal requires a value\n"));
      child.stderr.emit(
        "data",
        Buffer.from("  `dcc --help` lists every option.\n"),
      );
      child.emit("exit", 1);
    });
    return child;
  };
  const readFileFn = async () => {
    throw new Error("ENOENT: no such file");
  };
  const write = process.stderr.write;
  process.stderr.write = () => true;
  try {
    const result = await runJob(
      {
        agentRunId: "req-9",
        targetInput: "https://example.com",
        description: "",
      },
      {
        dccCliPath: "/dcc/cli/dist/cli.js",
        traceRoot: "/traces",
        spawnFn,
        readFileFn,
      },
    );
    assert.equal(result.status, "error");
    assert.equal(
      result.error,
      "dcc exited 1 without a result: run: --goal requires a value / `dcc --help` lists every option.",
    );
  } finally {
    process.stderr.write = write;
  }
});

test("runJob returns status error when result.json is missing", async () => {
  const spawnFn = fakeSpawn();
  const readFileFn = async () => {
    throw new Error("ENOENT: no such file");
  };

  const result = await runJob(
    {
      agentRunId: "req-2",
      targetInput: "https://example.com",
      description: "...",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      traceRoot: "/traces",
      spawnFn,
      readFileFn,
    },
  );

  assert.equal(result.status, "error");
  assert.match(result.error, /failed to read result\.json/);
  assert.match(result.traceDir, TRACE_DIR_RE("req-2"));
});

test("runJob returns status error when result.json has no status field", async () => {
  const spawnFn = fakeSpawn();
  const readFileFn = async () => JSON.stringify({ steps: [] });

  const result = await runJob(
    {
      agentRunId: "req-3",
      targetInput: "https://example.com",
      description: "...",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      traceRoot: "/traces",
      spawnFn,
      readFileFn,
    },
  );

  assert.equal(result.status, "error");
  assert.match(result.error, /missing status/);
});

test("runJob forwards dcc's error field from result.json when present", async () => {
  const spawnFn = fakeSpawn();
  const readFileFn = async () =>
    JSON.stringify({ status: "error", error: "site blocked automated access" });

  const result = await runJob(
    {
      agentRunId: "req-4",
      targetInput: "https://example.com",
      description: "...",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      traceRoot: "/traces",
      spawnFn,
      readFileFn,
    },
  );

  assert.equal(result.status, "error");
  assert.equal(result.error, "site blocked automated access");
  assert.match(result.traceDir, TRACE_DIR_RE("req-4"));
});

test("runJob omits error field when result.json doesn't include one", async () => {
  const spawnFn = fakeSpawn();
  const readFileFn = async () => JSON.stringify({ status: "success" });

  const result = await runJob(
    {
      agentRunId: "req-5",
      targetInput: "https://example.com",
      description: "...",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      traceRoot: "/traces",
      spawnFn,
      readFileFn,
    },
  );

  assert.equal(result.status, "success");
  assert.equal("error" in result, false);
  assert.deepEqual(result.result, { status: "success" });
});

test("runJob loads screenshot.png as base64 into step.screenshotBase64 and returns result", async () => {
  const spawnFn = fakeSpawn();
  const fakePng0 = Buffer.from("fake-png-0");
  const fakePng1 = Buffer.from("fake-png-1");

  const readFileFn = async (filePath) => {
    if (filePath.endsWith("result.json")) {
      return JSON.stringify({
        status: "success",
        steps: [
          { step: 0, reason: "step 0" },
          { step: 1, reason: "step 1" },
        ],
        findings: ["item 1"],
      });
    }
    if (filePath.endsWith(path.join("0000", "screenshot.png"))) {
      return fakePng0;
    }
    if (filePath.endsWith(path.join("0001", "screenshot.png"))) {
      return fakePng1;
    }
    throw new Error("ENOENT: not found");
  };

  const result = await runJob(
    {
      agentRunId: "req-6",
      targetInput: "https://example.com",
      description: "goal",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      traceRoot: "/traces",
      spawnFn,
      readFileFn,
    },
  );

  assert.equal(result.status, "success");
  assert.ok(result.result);
  assert.equal(result.result.steps.length, 2);
  assert.equal(
    result.result.steps[0].screenshotBase64,
    fakePng0.toString("base64"),
  );
  assert.equal(
    result.result.steps[1].screenshotBase64,
    fakePng1.toString("base64"),
  );
  assert.deepEqual(result.result.findings, ["item 1"]);
});

test("runJob leaves step.screenshotBase64 undefined when screenshot.png is absent", async () => {
  const spawnFn = fakeSpawn();
  const readFileFn = async (filePath) => {
    if (filePath.endsWith("result.json")) {
      return JSON.stringify({
        status: "success",
        steps: [{ step: 0, reason: "step 0" }],
      });
    }
    throw new Error("ENOENT: not found");
  };

  const result = await runJob(
    {
      agentRunId: "req-7",
      targetInput: "https://example.com",
      description: "goal",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      traceRoot: "/traces",
      spawnFn,
      readFileFn,
    },
  );

  assert.equal(result.status, "success");
  assert.ok(result.result);
  assert.equal(result.result.steps.length, 1);
  assert.equal(result.result.steps[0].screenshotBase64, undefined);
});

test("buildRunArgs drives the lab phone for an iOS target instead of a browser URL", async () => {
  const { buildRunArgs } = await import("../job-runner.mjs");
  const args = buildRunArgs(
    {
      agentRunId: "req-3",
      targetInput: "com.spotify.client",
      description: "play a song",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      target: { kind: "ios", udid: "UDID-1", wdaUrl: "http://127.0.0.1:8100" },
      maxSteps: 20,
    },
    "/traces/run-req-3-1",
  );
  assert.deepEqual(args, [
    "/dcc/cli/dist/cli.js",
    "run",
    "--target",
    "ios-device:UDID-1",
    "--wda-url",
    "http://127.0.0.1:8100",
    "--goal",
    "play a song",
    "--brain",
    "qwen",
    "--model",
    "qwen3.8:27b",
    "--trace-dir",
    "/traces/run-req-3-1",
    "--max-steps",
    "20",
    "--max-ms",
    "600000",
    "--verify-done",
    "--auto-answer",
    "2",
  ]);
});

test("buildRunArgs names the app to dcc when the iOS target carries one", async () => {
  const { buildRunArgs } = await import("../job-runner.mjs");
  const args = buildRunArgs(
    {
      agentRunId: "req-4",
      targetInput: "com.aljazeera.mobile",
      description: "open sports",
    },
    {
      dccCliPath: "/dcc/cli/dist/cli.js",
      target: {
        kind: "ios",
        udid: "UDID-1",
        wdaUrl: "http://127.0.0.1:8100",
        app: { bundleId: "com.aljazeera.mobile", name: "Al Jazeera" },
      },
      autoAnswer: 1,
    },
    "/traces/run-req-4-1",
  );
  const at = (flag) => args[args.indexOf(flag) + 1];
  assert.equal(at("--app"), "com.aljazeera.mobile");
  assert.equal(at("--app-name"), "Al Jazeera");
  assert.equal(at("--auto-answer"), "1");
  assert.ok(args.includes("--verify-done"));
  assert.ok(
    args.indexOf("--app") > args.indexOf("--wda-url") &&
      args.indexOf("--app") < args.indexOf("--goal"),
  );
});
