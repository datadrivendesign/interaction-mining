import { spawn } from "node:child_process";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { classifyTarget } from "./target.mjs";
import { runJob } from "./job-runner.mjs";
import { diagnoseWdaDown } from "./wda-health.mjs";

/**
 * Runs one agent run against the lab iPhone.
 *
 * The phone path is "check, install if needed, launch, run":
 *   1. refuse while the phone is reserved (a lock file, or a benchmark run
 *      process) or while another WebDriverAgent session is driving it — WDA
 *      serves one session and a new one silently hijacks the old;
 *   2. resolve the labmate's input (bundle id or App Store link) through
 *      Apple's public lookup, which gives the track id the installer needs
 *      and the price (only free apps can be installed unattended). A bundle
 *      id the store doesn't know (Settings, Safari) runs only if it is
 *      already on the phone;
 *   3. `dcc apps list` — devicectl's view of what is installed — and, when the
 *      app is missing, `dcc apps install` with a one-app list; devicectl is
 *      re-read afterwards because the installer treats the store button as a
 *      hint, not the truth;
 *   4. launch the app with devicectl (no WDA session needed, so nothing is
 *      left behind for `dcc run` to hijack), then the ordinary `dcc run`
 *      against the phone target.
 * Everything goes through dcc's built CLI or Apple's tools; nothing in the
 * dcc repo is touched.
 */

const LOOKUP_URL = "https://itunes.apple.com/lookup";
const OK_INSTALL = new Set(["installed", "already_installed"]);
const BENCHMARK_PROCESS_PATTERN = "run_ios_bench_v";

/**
 * Runs a command to completion and captures its output. Never rejects: a
 * spawn error or a timeout comes back as `error`, with `code` null.
 * @param {typeof spawn} spawnFn
 * @param {string} cmd
 * @param {string[]} args
 * @param {{timeoutMs?: number}} [opts]
 * @returns {Promise<{code: number | null, stdout: string, stderr: string, error?: string}>}
 */
export function execCapture(spawnFn, cmd, args, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timer = null;
    const finish = (code, error) => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      resolve({ code, stdout, stderr, ...(error ? { error } : {}) });
    };
    let child;
    try {
      child = spawnFn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      finish(null, err instanceof Error ? err.message : String(err));
      return;
    }
    timer = setTimeout(() => {
      try {
        child.kill?.("SIGTERM");
      } catch {
        // already gone
      }
      finish(null, `timed out after ${Math.round(timeoutMs / 1000)} s`);
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (err) =>
      finish(null, err instanceof Error ? err.message : String(err)),
    );
    child.on("exit", (code) => finish(code));
  });
}

function lastLine(text) {
  const lines = String(text ?? "")
    .trim()
    .split("\n")
    .filter((l) => l.trim() !== "");
  return lines.length > 0 ? lines[lines.length - 1].trim() : "";
}

// Why a captured command failed: the spawn/timeout error, else the last line
// it printed to stderr, else its exit code.
function failureReason(r) {
  if (r.error) return r.error;
  const line = lastLine(r.stderr);
  return line !== "" ? line : `exit ${r.code}`;
}

/**
 * Resolves a bundle id or App Store track id through Apple's public lookup.
 * @param {{input: string, bundleId?: string, trackId?: number}} target
 * @param {{fetchFn?: typeof fetch, country?: string}} [opts]
 * @returns {Promise<{trackId: number, bundleId: string, name: string, price: number | null, fileSizeBytes?: number}>}
 */
export async function lookupStoreApp(target, opts = {}) {
  const fetchFn = opts.fetchFn ?? fetch;
  const country = opts.country ?? "us";
  const query =
    typeof target.trackId === "number"
      ? `id=${target.trackId}`
      : `bundleId=${encodeURIComponent(target.bundleId ?? "")}`;
  const res = await fetchFn(`${LOOKUP_URL}?${query}&country=${country}`, {
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`App Store lookup failed (${res.status})`);
  const json = await res.json();
  const results = Array.isArray(json?.results) ? json.results : [];
  const hit = results.find(
    (r) =>
      r &&
      typeof r === "object" &&
      typeof r.bundleId === "string" &&
      typeof r.trackId === "number",
  );
  if (!hit) {
    const err = new Error(`not found on the App Store: ${target.input}`);
    // Not a failure by itself: Apple's own apps (Settings, Safari) are not in
    // the store but are on the phone; the runner checks the phone next.
    /** @type {any} */ (err).notOnStore = true;
    throw err;
  }
  const size = Number(hit.fileSizeBytes);
  return {
    trackId: hit.trackId,
    bundleId: hit.bundleId,
    name:
      typeof hit.trackName === "string" && hit.trackName !== ""
        ? hit.trackName
        : hit.bundleId,
    price: typeof hit.price === "number" ? hit.price : null,
    ...(Number.isFinite(size) && size > 0 ? { fileSizeBytes: size } : {}),
  };
}

/**
 * Bundle ids from `dcc apps list` output (one `bundleId\tversion\tname` per line).
 * @param {string} stdout
 * @returns {Set<string>}
 */
export function parseInstalledList(stdout) {
  return new Set(parseInstalledApps(stdout).keys());
}

/**
 * Bundle id -> display name from `dcc apps list` output; the name falls back
 * to the bundle id when the list has none.
 * @param {string} stdout
 * @returns {Map<string, string>}
 */
export function parseInstalledApps(stdout) {
  const apps = new Map();
  for (const line of String(stdout ?? "").split("\n")) {
    const cols = line.split("\t");
    const id = cols[0].trim();
    if (id === "") continue;
    const name = (cols[2] ?? "").trim();
    apps.set(id, name !== "" ? name : id);
  }
  return apps;
}

/**
 * The last recorded outcome for one bundle in an install-results JSONL file.
 * @param {string} text
 * @param {string} bundleId
 * @returns {{result: string, detail?: string} | null}
 */
export function lastInstallOutcome(text, bundleId) {
  let found = null;
  for (const line of String(text ?? "").split("\n")) {
    if (line.trim() === "") continue;
    try {
      const row = JSON.parse(line);
      if (row && row.bundleId === bundleId && typeof row.result === "string") {
        found = {
          result: row.result,
          ...(typeof row.detail === "string" ? { detail: row.detail } : {}),
        };
      }
    } catch {
      // not a JSON line; skip
    }
  }
  return found;
}

/**
 * WebDriverAgent's state from GET /status: unreachable, idle, or holding a session.
 * @param {string} wdaUrl
 * @param {typeof fetch} fetchFn
 * @returns {Promise<{reachable: boolean, sessionId: string | null}>}
 */
export async function wdaState(wdaUrl, fetchFn = fetch) {
  try {
    const res = await fetchFn(`${wdaUrl}/status`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return { reachable: false, sessionId: null };
    const json = await res.json();
    const sid = json?.sessionId;
    return {
      reachable: true,
      sessionId: typeof sid === "string" && sid !== "" ? sid : null,
    };
  } catch {
    return { reachable: false, sessionId: null };
  }
}

/**
 * @param {{agentRunId: string, targetInput: string, description: string}} job
 * @param {{
 *   dccCliPath: string,
 *   traceRoot: string,
 *   udid?: string,
 *   wdaUrl?: string,
 *   wdaProfilePath?: string | null,
 *   wdaLogPath?: string | null,
 *   diagnoseWda?: typeof diagnoseWdaDown,
 *   install?: boolean,
 *   lockPath?: string,
 *   country?: string,
 *   model?: string,
 *   maxSteps?: number,
 *   maxMs?: number,
 *   installTimeoutMs?: number,
 *   launchSettleMs?: number,
 *   spawnFn?: typeof spawn,
 *   fetchFn?: typeof fetch,
 *   readFileFn?: typeof readFile,
 *   fs?: Partial<{mkdir: typeof mkdir, readFile: typeof readFile, writeFile: typeof writeFile, unlink: typeof unlink}>,
 *   sleep?: (ms: number) => Promise<void>,
 *   log?: (line: string) => void,
 *   signal?: AbortSignal,
 *   onTraceDir?: (traceDir: string) => void,
 * }} opts
 * @returns {Promise<{status: string, error?: string, traceDir: string, busy?: boolean, result?: Record<string, unknown>}>}
 */
export async function runIosJob(job, opts) {
  const spawnFn = opts.spawnFn ?? spawn;
  const fetchFn = opts.fetchFn ?? fetch;
  const fs = { mkdir, readFile, writeFile, unlink, ...(opts.fs ?? {}) };
  const sleep =
    opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const log = opts.log ?? ((line) => console.log(`dcc-worker: ${line}`));
  const wdaUrl = opts.wdaUrl ?? "http://127.0.0.1:8100";
  const lockPath =
    opts.lockPath ?? path.join(os.homedir(), ".dcc", "phone.lock");
  const country = opts.country ?? "us";

  // A failure before `dcc run` has no trace directory; the callback still
  // needs a non-empty path, so name the one the run would have used.
  const plannedTraceDir = path.join(
    opts.traceRoot,
    `run-${job.agentRunId}-${Date.now()}`,
  );
  const fail = (error) => ({
    status: "error",
    error,
    traceDir: plannedTraceDir,
  });

  const target = classifyTarget(job.targetInput);
  if (target === null || target.kind !== "ios")
    return fail(`not an iOS target: ${job.targetInput}`);
  if (!opts.udid)
    return fail(
      "iOS targets are not enabled on this worker (DCC_IOS_UDID is unset)",
    );
  const deviceTarget = `ios-device:${opts.udid}`;

  // 1. The phone is shared with the benchmark: a lock file (ours or the
  //    benchmark's) or a live benchmark process means "not now".
  const existingLock = await fs.readFile(lockPath, "utf8").catch(() => null);
  // busy: not the run's fault, so the worker puts it back in the queue.
  if (existingLock !== null)
    return {
      ...fail(
        `the lab phone is reserved (${lastLine(existingLock) || lockPath})`,
      ),
      busy: true,
    };
  const bench = await execCapture(
    spawnFn,
    "pgrep",
    ["-f", BENCHMARK_PROCESS_PATTERN],
    { timeoutMs: 10_000 },
  );
  if (bench.code === 0)
    return {
      ...fail("the lab phone is busy with a benchmark run; try again later"),
      busy: true,
    };

  await fs.mkdir(path.dirname(lockPath), { recursive: true });
  await fs.writeFile(
    lockPath,
    `dcc-worker run ${job.agentRunId} ${new Date().toISOString()}\n`,
  );
  try {
    // 2. What app is this, and can it be installed unattended?
    let app;
    try {
      app = await lookupStoreApp(target, { fetchFn, country });
    } catch (err) {
      // A bundle id the store doesn't know may still be on the phone (Apple's
      // own apps: Settings, Safari, Photos); step 4 decides. A store link the
      // store doesn't know is just wrong.
      const notOnStore =
        /** @type {any} */ (err)?.notOnStore === true &&
        typeof target.bundleId === "string";
      if (!notOnStore)
        return fail(err instanceof Error ? err.message : String(err));
      app = null;
    }

    // 3. WebDriverAgent must be up (the admin starts it with `dcc wda`) and idle.
    const wda = await wdaState(wdaUrl, fetchFn);
    // Down: say why when the profile or the `dcc wda` log can tell.
    if (!wda.reachable) {
      const diagnose = opts.diagnoseWda ?? diagnoseWdaDown;
      return fail(
        await diagnose({
          wdaUrl,
          profilePath: opts.wdaProfilePath ?? null,
          logPath: opts.wdaLogPath ?? null,
        }),
      );
    }
    if (wda.sessionId !== null) {
      return fail(
        `another WebDriverAgent session (${wda.sessionId}) is driving the phone (the remote page or a run); try again later`,
      );
    }

    // 4. Installed? devicectl decides. `--all` keeps Apple's own apps in the
    //    list (dcc hides them by default), so Maps or Safari count as present.
    const listInstalled = async () => {
      const r = await execCapture(
        spawnFn,
        "node",
        [opts.dccCliPath, "apps", "list", "--target", deviceTarget, "--all"],
        { timeoutMs: 120_000 },
      );
      if (r.code !== 0)
        throw new Error(`could not list the phone's apps: ${failureReason(r)}`);
      return parseInstalledApps(r.stdout);
    };
    let installed;
    try {
      installed = await listInstalled();
    } catch (err) {
      return fail(err instanceof Error ? err.message : String(err));
    }
    let installedByWorker = false;

    if (app === null) {
      // Not in the App Store: run it only if it is already on the phone.
      const bundleId = /** @type {string} */ (target.bundleId);
      const name = installed.get(bundleId);
      if (name === undefined)
        return fail(
          `${bundleId} is not on the App Store and not installed on the lab phone, so it cannot be installed automatically`,
        );
      app = { trackId: null, bundleId, name, price: null };
    }

    if (!installed.has(app.bundleId)) {
      if (opts.install === false) {
        return fail(
          `${app.name} (${app.bundleId}) is not installed on the lab phone and automatic install is off`,
        );
      }
      if (app.price !== null && app.price > 0) {
        return fail(
          `${app.name} (${app.bundleId}) is a paid app; only free apps can be installed automatically`,
        );
      }
      const installDir = path.join(opts.traceRoot, "installs");
      await fs.mkdir(installDir, { recursive: true });
      const appsFile = path.join(
        installDir,
        `run-${job.agentRunId}-${Date.now()}.json`,
      );
      const outFile = `${appsFile.replace(/\.json$/, "")}.install-results.jsonl`;
      await fs.writeFile(
        appsFile,
        JSON.stringify(
          [
            {
              trackId: app.trackId,
              bundleId: app.bundleId,
              name: app.name,
              ...(app.fileSizeBytes
                ? { fileSizeBytes: app.fileSizeBytes }
                : {}),
            },
          ],
          null,
          2,
        ),
      );
      log(
        `installing ${app.name} (${app.bundleId}) on the lab phone for run ${job.agentRunId}`,
      );
      const r = await execCapture(
        spawnFn,
        "node",
        [
          opts.dccCliPath,
          "apps",
          "install",
          "--target",
          deviceTarget,
          "--apps",
          appsFile,
          "--out",
          outFile,
          "--wda-url",
          wdaUrl,
          "--no-wait",
          "--country",
          country,
        ],
        { timeoutMs: opts.installTimeoutMs ?? 900_000 },
      );
      const outcome = lastInstallOutcome(
        await fs.readFile(outFile, "utf8").catch(() => ""),
        app.bundleId,
      );
      if (outcome === null || !OK_INSTALL.has(outcome.result)) {
        const why = outcome
          ? `${outcome.result}${outcome.detail ? `: ${outcome.detail}` : ""}`
          : failureReason(r);
        return fail(`could not install ${app.name} (${app.bundleId}): ${why}`);
      }
      let again;
      try {
        again = await listInstalled();
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      if (!again.has(app.bundleId)) {
        return fail(
          `the installer reported ${outcome.result} for ${app.bundleId}, but the phone does not list it`,
        );
      }
      installedByWorker = true;
    }

    // 5. Launch fresh, then run. devicectl needs no WDA session, so `dcc run`
    //    opens the only one. The launch can fail once with CoreDeviceError
    //    10004 ("the process identifier of the launched application could
    //    not be determined; it may have already terminated"): with
    //    --terminate-existing, devicectl kills the old instance and asks for
    //    the new pid before iOS has registered it. Al Jazeera, 2026-12-03,
    //    after the phone had sat idle for hours; the same command by hand
    //    seconds later worked. So: a few attempts, a moment apart.
    const launchArgs = [
      "devicectl",
      "device",
      "process",
      "launch",
      "--terminate-existing",
      "--device",
      opts.udid,
      app.bundleId,
    ];
    const attempts = opts.launchAttempts ?? 3;
    let launch;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      launch = await execCapture(spawnFn, "xcrun", launchArgs, {
        timeoutMs: 60_000,
      });
      if (launch.code === 0) break;
      if (attempt < attempts) {
        log(
          `launch of ${app.bundleId} failed (attempt ${attempt} of ${attempts}): ${failureReason(launch)}; retrying`,
        );
        await sleep(opts.launchRetryMs ?? 3_000);
      }
    }
    if (launch.code !== 0) {
      return fail(
        `could not launch ${app.bundleId} on the lab phone: ${failureReason(launch)}`,
      );
    }
    await sleep(opts.launchSettleMs ?? 2_000);

    const run = await runJob(job, {
      dccCliPath: opts.dccCliPath,
      traceRoot: opts.traceRoot,
      ...(opts.model !== undefined ? { model: opts.model } : {}),
      ...(opts.maxSteps !== undefined ? { maxSteps: opts.maxSteps } : {}),
      ...(opts.maxMs !== undefined ? { maxMs: opts.maxMs } : {}),
      target: {
        kind: "ios",
        udid: opts.udid,
        wdaUrl,
        app: { bundleId: app.bundleId, name: app.name },
      },
      spawnFn,
      ...(opts.readFileFn !== undefined ? { readFileFn: opts.readFileFn } : {}),
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      ...(opts.onTraceDir !== undefined ? { onTraceDir: opts.onTraceDir } : {}),
    });
    const appInfo = {
      platform: "ios",
      bundleId: app.bundleId,
      name: app.name,
      trackId: app.trackId,
      installedByWorker,
    };
    return run.result
      ? { ...run, result: { ...run.result, app: appInfo } }
      : { ...run, app: appInfo };
  } finally {
    await fs.unlink(lockPath).catch(() => undefined);
  }
}
