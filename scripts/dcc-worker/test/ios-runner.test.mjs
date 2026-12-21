import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  execCapture,
  lastInstallOutcome,
  lookupStoreApp,
  parseInstalledApps,
  parseInstalledList,
  runIosJob,
  wdaState,
} from "../ios-runner.mjs";

const UDID = "00008140-TESTUDID";
const CLI = "/dcc/cli/dist/cli.js";
const JOB = {
  agentRunId: "req-ios",
  targetInput: "com.spotify.client",
  description: "play a song",
};
const SPOTIFY = {
  trackId: 324684580,
  bundleId: "com.spotify.client",
  trackName: "Spotify",
  price: 0,
  fileSizeBytes: "123",
};

/** A spawn stand-in that answers each command from `plan(cmd, args)`. */
function fakeSpawn(plan) {
  const calls = [];
  const spawnFn = (cmd, args, options) => {
    calls.push({ cmd, args, options });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    const r = plan(cmd, args, calls.length) ?? { code: 0 };
    queueMicrotask(() => {
      if (r.stdout) child.stdout.emit("data", r.stdout);
      if (r.stderr) child.stderr.emit("data", r.stderr);
      child.emit("exit", r.code ?? 0);
    });
    return child;
  };
  spawnFn.calls = calls;
  return spawnFn;
}

/** In-memory files for the lock, the apps list and the install results. */
function fakeFs(initial = {}) {
  const files = new Map(Object.entries(initial));
  return {
    files,
    mkdir: async () => undefined,
    readFile: async (p, enc) => {
      if (!files.has(p)) {
        const err = new Error(`ENOENT: ${p}`);
        err.code = "ENOENT";
        throw err;
      }
      const v = files.get(p);
      return enc ? String(v) : Buffer.from(String(v));
    },
    writeFile: async (p, data) => {
      files.set(p, String(data));
    },
    unlink: async (p) => {
      files.delete(p);
    },
  };
}

function fakeFetch({
  lookup = [SPOTIFY],
  wda = { sessionId: "" },
  wdaOk = true,
} = {}) {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(String(url));
    if (String(url).startsWith("https://itunes.apple.com/lookup")) {
      return {
        ok: true,
        json: async () => ({ resultCount: lookup.length, results: lookup }),
      };
    }
    if (String(url).endsWith("/status")) {
      if (!wdaOk) throw new Error("ECONNREFUSED");
      return { ok: true, json: async () => wda };
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  fetchFn.urls = urls;
  return fetchFn;
}

// The run's result.json, served through runJob's readFileFn.
const readResult = async (p) => {
  if (/result\.json$/.test(p))
    return JSON.stringify({ status: "success", steps: [] });
  const err = new Error(`ENOENT: ${p}`);
  err.code = "ENOENT";
  throw err;
};

function baseOpts(overrides = {}) {
  return {
    dccCliPath: CLI,
    traceRoot: "/traces",
    udid: UDID,
    wdaUrl: "http://127.0.0.1:8100",
    lockPath: "/locks/phone.lock",
    readFileFn: readResult,
    sleep: async () => undefined,
    log: () => {},
    ...overrides,
  };
}

const isListCall = (c) =>
  c.cmd === "node" && c.args[1] === "apps" && c.args[2] === "list";
const isInstallCall = (c) =>
  c.cmd === "node" && c.args[1] === "apps" && c.args[2] === "install";
const isLaunchCall = (c) => c.cmd === "xcrun" && c.args[0] === "devicectl";
const isRunCall = (c) => c.cmd === "node" && c.args[1] === "run";

test("execCapture collects stdout/stderr and the exit code", async () => {
  const spawnFn = fakeSpawn(() => ({
    code: 3,
    stdout: "a\tb\n",
    stderr: "warn\n",
  }));
  const r = await execCapture(spawnFn, "x", ["y"]);
  assert.deepEqual(r, { code: 3, stdout: "a\tb\n", stderr: "warn\n" });
  assert.deepEqual(spawnFn.calls[0].options, {
    stdio: ["ignore", "pipe", "pipe"],
  });
});

test("execCapture reports a timeout instead of hanging", async () => {
  const spawnFn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    return child;
  };
  const r = await execCapture(spawnFn, "sleep", ["forever"], { timeoutMs: 20 });
  assert.equal(r.code, null);
  assert.match(r.error, /timed out/);
});

test("lookupStoreApp resolves a bundle id and an App Store track id", async () => {
  const fetchFn = fakeFetch();
  const byBundle = await lookupStoreApp(
    { input: "com.spotify.client", bundleId: "com.spotify.client" },
    { fetchFn },
  );
  assert.deepEqual(byBundle, {
    trackId: 324684580,
    bundleId: "com.spotify.client",
    name: "Spotify",
    price: 0,
    fileSizeBytes: 123,
  });
  assert.match(
    fetchFn.urls[0],
    /lookup\?bundleId=com\.spotify\.client&country=us$/,
  );

  await lookupStoreApp(
    { input: "https://apps.apple.com/us/app/id324684580", trackId: 324684580 },
    { fetchFn },
  );
  assert.match(fetchFn.urls[1], /lookup\?id=324684580&country=us$/);
});

test("lookupStoreApp fails clearly when the store has no such app", async () => {
  await assert.rejects(
    lookupStoreApp(
      { input: "com.nope.app", bundleId: "com.nope.app" },
      { fetchFn: fakeFetch({ lookup: [] }) },
    ),
    /not found on the App Store: com\.nope\.app/,
  );
});

test("parseInstalledList and lastInstallOutcome read dcc's outputs", () => {
  const ids = parseInstalledList("com.a.one\t1.0\tOne\ncom.b.two\t\t\n\n");
  assert.deepEqual([...ids], ["com.a.one", "com.b.two"]);
  const text = [
    JSON.stringify({ bundleId: "com.a.one", result: "timeout" }),
    "not json",
    JSON.stringify({ bundleId: "com.a.one", result: "installed" }),
    JSON.stringify({ bundleId: "com.b.two", result: "paid" }),
  ].join("\n");
  assert.deepEqual(lastInstallOutcome(text, "com.a.one"), {
    result: "installed",
  });
  assert.deepEqual(lastInstallOutcome(text, "com.b.two"), { result: "paid" });
  assert.equal(lastInstallOutcome(text, "com.c.three"), null);
});

test("parseInstalledApps keeps each app's name, falling back to its bundle id", () => {
  const apps = parseInstalledApps(
    "com.apple.Preferences\t26.2\tSettings\ncom.x.noname\t1\t\n\n",
  );
  assert.equal(apps.get("com.apple.Preferences"), "Settings");
  assert.equal(apps.get("com.x.noname"), "com.x.noname");
  assert.equal(apps.size, 2);
});

test("wdaState distinguishes unreachable, idle and busy", async () => {
  assert.deepEqual(await wdaState("http://w", fakeFetch({ wdaOk: false })), {
    reachable: false,
    sessionId: null,
  });
  assert.deepEqual(await wdaState("http://w", fakeFetch()), {
    reachable: true,
    sessionId: null,
  });
  assert.deepEqual(
    await wdaState("http://w", fakeFetch({ wda: { sessionId: "S1" } })),
    { reachable: true, sessionId: "S1" },
  );
});

test("an installed app is launched and run without an install step", async () => {
  const spawnFn = fakeSpawn((cmd, args) => {
    if (cmd === "pgrep") return { code: 1 };
    if (args?.[2] === "list")
      return {
        code: 0,
        stdout: "com.spotify.client\t9.0\tSpotify\ncom.other.app\t1\tOther\n",
      };
    return { code: 0 };
  });
  const fs = fakeFs();
  let lockDuringRun = null;
  const readFileFn = async (p) => {
    lockDuringRun = fs.files.get("/locks/phone.lock") ?? null;
    return readResult(p);
  };

  const out = await runIosJob(
    JOB,
    baseOpts({ spawnFn, fetchFn: fakeFetch(), fs, readFileFn }),
  );

  assert.equal(out.status, "success");
  assert.deepEqual(out.result.app, {
    platform: "ios",
    bundleId: "com.spotify.client",
    name: "Spotify",
    trackId: 324684580,
    installedByWorker: false,
  });
  const kinds = spawnFn.calls.map((c) =>
    c.cmd === "pgrep"
      ? "pgrep"
      : isListCall(c)
        ? "list"
        : isInstallCall(c)
          ? "install"
          : isLaunchCall(c)
            ? "launch"
            : isRunCall(c)
              ? "run"
              : c.cmd,
  );
  assert.deepEqual(kinds, ["pgrep", "list", "launch", "run"]);
  const launch = spawnFn.calls.find(isLaunchCall);
  assert.deepEqual(launch.args, [
    "devicectl",
    "device",
    "process",
    "launch",
    "--terminate-existing",
    "--device",
    UDID,
    "com.spotify.client",
  ]);
  const run = spawnFn.calls.find(isRunCall);
  assert.deepEqual(run.args.slice(0, 6), [
    CLI,
    "run",
    "--target",
    `ios-device:${UDID}`,
    "--wda-url",
    "http://127.0.0.1:8100",
  ]);
  assert.ok(run.args.includes("--goal") && run.args.includes("play a song"));
  assert.match(lockDuringRun, /^dcc-worker run req-ios /);
  assert.equal(fs.files.has("/locks/phone.lock"), false);
});

test("a missing app is installed from the store, confirmed, then run", async () => {
  let listCalls = 0;
  const fs = fakeFs();
  const spawnFn = fakeSpawn((cmd, args) => {
    if (cmd === "pgrep") return { code: 1 };
    if (args?.[2] === "list") {
      listCalls += 1;
      return {
        code: 0,
        stdout:
          listCalls === 1
            ? "com.other.app\t1\tOther\n"
            : "com.other.app\t1\tOther\ncom.spotify.client\t9\tSpotify\n",
      };
    }
    if (args?.[2] === "install") {
      const out = args[args.indexOf("--out") + 1];
      fs.files.set(
        out,
        `${JSON.stringify({ bundleId: "com.spotify.client", result: "installed" })}\n`,
      );
      return { code: 0, stdout: "[1/1] Spotify: installed (41s)\n" };
    }
    return { code: 0 };
  });

  const out = await runIosJob(
    JOB,
    baseOpts({ spawnFn, fetchFn: fakeFetch(), fs }),
  );

  assert.equal(out.status, "success");
  assert.equal(out.result.app.installedByWorker, true);
  const install = spawnFn.calls.find(isInstallCall);
  assert.deepEqual(install.args.slice(0, 5), [
    CLI,
    "apps",
    "install",
    "--target",
    `ios-device:${UDID}`,
  ]);
  const appsFile = install.args[install.args.indexOf("--apps") + 1];
  assert.deepEqual(JSON.parse(fs.files.get(appsFile)), [
    {
      trackId: 324684580,
      bundleId: "com.spotify.client",
      name: "Spotify",
      fileSizeBytes: 123,
    },
  ]);
  assert.ok(install.args.includes("--no-wait"));
  assert.deepEqual(
    install.args.slice(
      install.args.indexOf("--wda-url"),
      install.args.indexOf("--wda-url") + 2,
    ),
    ["--wda-url", "http://127.0.0.1:8100"],
  );
  assert.equal(listCalls, 2);
  assert.deepEqual(spawnFn.calls.find(isListCall).args, [
    CLI,
    "apps",
    "list",
    "--target",
    `ios-device:${UDID}`,
    "--all",
  ]);
  assert.ok(spawnFn.calls.some(isLaunchCall));
  assert.ok(spawnFn.calls.some(isRunCall));
});

test("an install that does not land fails the job before launch or run", async () => {
  const fs = fakeFs();
  const spawnFn = fakeSpawn((cmd, args) => {
    if (cmd === "pgrep") return { code: 1 };
    if (args?.[2] === "list") return { code: 0, stdout: "" };
    if (args?.[2] === "install") {
      const out = args[args.indexOf("--out") + 1];
      fs.files.set(
        out,
        `${JSON.stringify({ bundleId: "com.spotify.client", result: "needs_human", detail: "Sign in required" })}\n`,
      );
      return { code: 0 };
    }
    return { code: 0 };
  });

  const out = await runIosJob(
    JOB,
    baseOpts({ spawnFn, fetchFn: fakeFetch(), fs }),
  );

  assert.equal(out.status, "error");
  assert.match(
    out.error,
    /could not install Spotify \(com\.spotify\.client\): needs_human: Sign in required/,
  );
  assert.equal(spawnFn.calls.some(isLaunchCall), false);
  assert.equal(spawnFn.calls.some(isRunCall), false);
  assert.equal(fs.files.has("/locks/phone.lock"), false);
});

test("a paid app is refused before any install attempt", async () => {
  const spawnFn = fakeSpawn((cmd, args) =>
    cmd === "pgrep"
      ? { code: 1 }
      : args?.[2] === "list"
        ? { code: 0, stdout: "" }
        : { code: 0 },
  );
  const out = await runIosJob(
    JOB,
    baseOpts({
      spawnFn,
      fetchFn: fakeFetch({ lookup: [{ ...SPOTIFY, price: 4.99 }] }),
      fs: fakeFs(),
    }),
  );
  assert.equal(out.status, "error");
  assert.match(out.error, /paid app/);
  assert.equal(spawnFn.calls.some(isInstallCall), false);
});

test("with automatic install off, a missing app is reported instead of installed", async () => {
  const spawnFn = fakeSpawn((cmd, args) =>
    cmd === "pgrep"
      ? { code: 1 }
      : args?.[2] === "list"
        ? { code: 0, stdout: "" }
        : { code: 0 },
  );
  const out = await runIosJob(
    JOB,
    baseOpts({ spawnFn, fetchFn: fakeFetch(), fs: fakeFs(), install: false }),
  );
  assert.equal(out.status, "error");
  assert.match(
    out.error,
    /not installed on the lab phone and automatic install is off/,
  );
  assert.equal(spawnFn.calls.some(isInstallCall), false);
});

test("a reserved phone (lock file) or a live benchmark run refuses the job up front", async () => {
  const spawnFn = fakeSpawn(() => ({ code: 0 }));
  const locked = await runIosJob(
    JOB,
    baseOpts({
      spawnFn,
      fetchFn: fakeFetch(),
      fs: fakeFs({
        "/locks/phone.lock": "benchmark run_phone_batch2 2026-12-03\n",
      }),
    }),
  );
  assert.equal(locked.status, "error");
  assert.match(
    locked.error,
    /reserved \(benchmark run_phone_batch2 2026-12-03\)/,
  );
  assert.equal(spawnFn.calls.length, 0);

  const benchSpawn = fakeSpawn((cmd) =>
    cmd === "pgrep"
      ? { code: 0, stdout: "123 node run_ios_bench_v3.mjs\n" }
      : { code: 0 },
  );
  const fs = fakeFs();
  const busy = await runIosJob(
    JOB,
    baseOpts({ spawnFn: benchSpawn, fetchFn: fakeFetch(), fs }),
  );
  assert.equal(busy.status, "error");
  assert.match(busy.error, /busy with a benchmark run/);
  assert.equal(benchSpawn.calls.length, 1);
  assert.equal(fs.files.has("/locks/phone.lock"), false);
});

test("WebDriverAgent down or already driving the phone stops the job before touching it", async () => {
  const spawnFn = fakeSpawn((cmd) =>
    cmd === "pgrep" ? { code: 1 } : { code: 0 },
  );
  const down = await runIosJob(
    JOB,
    baseOpts({ spawnFn, fetchFn: fakeFetch({ wdaOk: false }), fs: fakeFs() }),
  );
  assert.equal(down.status, "error");
  assert.match(
    down.error,
    /WebDriverAgent is not reachable at http:\/\/127\.0\.0\.1:8100/,
  );

  // With the profile and log settings, the reason comes from the diagnosis.
  const seen = [];
  const diagnosed = await runIosJob(
    JOB,
    baseOpts({
      spawnFn,
      fetchFn: fakeFetch({ wdaOk: false }),
      fs: fakeFs(),
      wdaProfilePath: "/wda/embedded.mobileprovision",
      wdaLogPath: "/wda/wda.log",
      diagnoseWda: async (args) => {
        seen.push(args);
        return "WebDriverAgent is not running on the lab iPhone: expired";
      },
    }),
  );
  assert.equal(diagnosed.status, "error");
  assert.equal(
    diagnosed.error,
    "WebDriverAgent is not running on the lab iPhone: expired",
  );
  assert.deepEqual(seen, [
    {
      wdaUrl: "http://127.0.0.1:8100",
      profilePath: "/wda/embedded.mobileprovision",
      logPath: "/wda/wda.log",
    },
  ]);

  const busy = await runIosJob(
    JOB,
    baseOpts({
      spawnFn,
      fetchFn: fakeFetch({ wda: { sessionId: "ABC" } }),
      fs: fakeFs(),
    }),
  );
  assert.equal(busy.status, "error");
  assert.match(busy.error, /another WebDriverAgent session \(ABC\)/);
  assert.equal(spawnFn.calls.filter(isListCall).length, 0);
});

test("a launch failure fails the job with devicectl's last line and never starts dcc run", async () => {
  const spawnFn = fakeSpawn((cmd, args) => {
    if (cmd === "pgrep") return { code: 1 };
    if (args?.[2] === "list")
      return { code: 0, stdout: "com.spotify.client\t9\tSpotify\n" };
    if (cmd === "xcrun")
      return {
        code: 1,
        stderr: "ERROR: The specified device was not found.\n",
      };
    return { code: 0 };
  });
  const out = await runIosJob(
    JOB,
    baseOpts({ spawnFn, fetchFn: fakeFetch(), fs: fakeFs() }),
  );
  assert.equal(out.status, "error");
  assert.match(
    out.error,
    /could not launch com\.spotify\.client on the lab phone: ERROR: The specified device was not found\./,
  );
  assert.equal(spawnFn.calls.some(isRunCall), false);
});

test("a launch that fails once with CoreDeviceError 10004 is retried and the job runs", async () => {
  // Al Jazeera, 2026-12-03: --terminate-existing killed the old instance and
  // devicectl asked for the new pid before iOS had registered it.
  const RACE =
    "ERROR: The process identifier of the launched application could not be determined. It may have already terminated. (com.apple.dt.CoreDeviceError error 10004 (0x2714))\n";
  let launches = 0;
  const spawnFn = fakeSpawn((cmd, args) =>
    cmd === "pgrep"
      ? { code: 1 }
      : args?.[2] === "list"
        ? { code: 0, stdout: "com.spotify.client\t9\tSpotify\n" }
        : cmd === "xcrun" && args?.[3] === "launch"
          ? launches++ === 0
            ? { code: 1, stderr: RACE }
            : { code: 0 }
          : { code: 0 },
  );
  const lines = [];
  const out = await runIosJob(
    JOB,
    baseOpts({
      spawnFn,
      fetchFn: fakeFetch(),
      fs: fakeFs(),
      log: (l) => lines.push(l),
    }),
  );
  assert.equal(out.status, "success");
  assert.equal(spawnFn.calls.filter(isLaunchCall).length, 2);
  assert.match(
    lines.find((l) => /retrying/.test(l)),
    /attempt 1 of 3.*error 10004/,
  );
});

test("a launch that keeps failing gives up after the attempts and never runs dcc", async () => {
  const spawnFn = fakeSpawn((cmd, args) =>
    cmd === "pgrep"
      ? { code: 1 }
      : args?.[2] === "list"
        ? { code: 0, stdout: "com.spotify.client\t9\tSpotify\n" }
        : cmd === "xcrun" && args?.[3] === "launch"
          ? { code: 1, stderr: "ERROR: still no pid\n" }
          : { code: 0 },
  );
  const out = await runIosJob(
    JOB,
    baseOpts({
      spawnFn,
      fetchFn: fakeFetch(),
      fs: fakeFs(),
      launchAttempts: 2,
    }),
  );
  assert.equal(out.status, "error");
  assert.match(
    out.error,
    /could not launch com\.spotify\.client on the lab phone: ERROR: still no pid/,
  );
  assert.equal(spawnFn.calls.filter(isLaunchCall).length, 2);
  assert.equal(spawnFn.calls.some(isRunCall), false);
});

test("an App Store link resolves by track id and runs the same way", async () => {
  const spawnFn = fakeSpawn((cmd, args) =>
    cmd === "pgrep"
      ? { code: 1 }
      : args?.[2] === "list"
        ? { code: 0, stdout: "com.spotify.client\t9\tSpotify\n" }
        : { code: 0 },
  );
  const fetchFn = fakeFetch();
  const out = await runIosJob(
    {
      ...JOB,
      targetInput: "https://apps.apple.com/us/app/spotify/id324684580",
    },
    baseOpts({ spawnFn, fetchFn, fs: fakeFs() }),
  );
  assert.equal(out.status, "success");
  assert.match(fetchFn.urls[0], /lookup\?id=324684580/);
  assert.equal(out.result.app.bundleId, "com.spotify.client");
});

test("an Apple app the store doesn't know runs when it is on the phone", async () => {
  const spawnFn = fakeSpawn((cmd, args) => {
    if (cmd === "pgrep") return { code: 1 };
    if (args?.[2] === "list")
      return {
        code: 0,
        stdout:
          "com.apple.Preferences\t26.2\tSettings\ncom.other.app\t1\tOther\n",
      };
    return { code: 0 };
  });
  const out = await runIosJob(
    { ...JOB, targetInput: "com.apple.Preferences", description: "dark mode" },
    baseOpts({ spawnFn, fetchFn: fakeFetch({ lookup: [] }), fs: fakeFs() }),
  );

  assert.equal(out.status, "success");
  assert.deepEqual(out.result.app, {
    platform: "ios",
    bundleId: "com.apple.Preferences",
    name: "Settings",
    trackId: null,
    installedByWorker: false,
  });
  assert.equal(spawnFn.calls.some(isInstallCall), false);
  const run = spawnFn.calls.find(isRunCall);
  assert.ok(run.args.includes("com.apple.Preferences"));
  assert.ok(run.args.includes("Settings"));
});

test("a bundle id neither in the store nor on the phone fails without installing", async () => {
  const spawnFn = fakeSpawn((cmd, args) => {
    if (cmd === "pgrep") return { code: 1 };
    if (args?.[2] === "list")
      return { code: 0, stdout: "com.other.app\t1\tOther\n" };
    return { code: 0 };
  });
  const fs = fakeFs();
  const out = await runIosJob(
    { ...JOB, targetInput: "com.nope.app" },
    baseOpts({ spawnFn, fetchFn: fakeFetch({ lookup: [] }), fs }),
  );

  assert.equal(out.status, "error");
  assert.match(
    out.error,
    /com\.nope\.app is not on the App Store and not installed on the lab phone/,
  );
  assert.equal(spawnFn.calls.some(isInstallCall), false);
  assert.equal(spawnFn.calls.some(isRunCall), false);
  assert.equal(fs.files.has("/locks/phone.lock"), false);
});

test("an App Store link the store doesn't know still fails at the lookup", async () => {
  const spawnFn = fakeSpawn((cmd) =>
    cmd === "pgrep" ? { code: 1 } : { code: 0 },
  );
  const out = await runIosJob(
    { ...JOB, targetInput: "https://apps.apple.com/us/app/nope/id999999999" },
    baseOpts({ spawnFn, fetchFn: fakeFetch({ lookup: [] }), fs: fakeFs() }),
  );

  assert.equal(out.status, "error");
  assert.match(out.error, /not found on the App Store/);
  assert.equal(spawnFn.calls.some(isListCall), false);
});

test("without a configured phone the runner refuses iOS jobs", async () => {
  const spawnFn = fakeSpawn(() => ({ code: 0 }));
  const out = await runIosJob(
    JOB,
    baseOpts({ spawnFn, udid: undefined, fs: fakeFs() }),
  );
  assert.equal(out.status, "error");
  assert.match(out.error, /DCC_IOS_UDID/);
  assert.equal(spawnFn.calls.length, 0);
});
