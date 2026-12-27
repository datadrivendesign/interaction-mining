import { DEFAULT_BRAIN_MODEL, runJob } from "./job-runner.mjs";
import { probeBrain } from "./brain-health.mjs";
import { runIosJob } from "./ios-runner.mjs";
import { classifyTarget } from "./target.mjs";
import { assessUsability } from "./usability.mjs";
import { createWorkerApi } from "./api.mjs";
import { runWorkerLoop } from "./poll.mjs";
import {
  expiryNotice,
  findWdaProfile,
  readProfileExpiry,
} from "./wda-health.mjs";

// The app this worker takes runs from (https; http only for localhost) and
// the token its worker API expects (AGENT_RUNS_WORKER_TOKEN on both sides).
const AGENT_RUNS_URL = process.env.AGENT_RUNS_URL;
const AGENT_RUNS_WORKER_TOKEN = process.env.AGENT_RUNS_WORKER_TOKEN;
const DCC_CLI_PATH = process.env.DCC_CLI_PATH;
// Every run's trace folder stays here: the lab's local backup copy.
const TRACE_ROOT =
  process.env.DCC_TRACE_ROOT ?? `${process.env.HOME}/.dcc/traces`;
// Ollama model tag for the qwen brain; runJob defaults it when unset.
const DCC_BRAIN_MODEL = process.env.DCC_BRAIN_MODEL;
// Ollama server. The same OLLAMA_URL reaches the `dcc run` child (dcc's CLI
// reads it) and the usability judge below, so one setting covers both.
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
// Bearer key for an Ollama behind a key-checking proxy. dcc reads it from the
// environment it inherits; the judge gets it passed below.
const OLLAMA_API_KEY = process.env.OLLAMA_API_KEY || undefined;
// Vision model that assesses usability after each run; set
// DCC_ASSESS_USABILITY=false to skip the assessment entirely.
const DCC_JUDGE_MODEL = process.env.DCC_JUDGE_MODEL ?? "gemma4:31b";
const ASSESS_USABILITY = process.env.DCC_ASSESS_USABILITY !== "false";
// The lab iPhone. Setting its udid enables iOS targets (a bundle id or an App
// Store link): the worker checks the app is installed, installs it when it is
// not (free apps only; DCC_IOS_INSTALL=false turns that off), launches it and
// runs `dcc run` against the phone over the WebDriverAgent at DCC_WDA_URL.
// DCC_PHONE_LOCK is the file that reserves the phone (default ~/.dcc/phone.lock).
const DCC_IOS_UDID = process.env.DCC_IOS_UDID;
const DCC_WDA_URL = process.env.DCC_WDA_URL ?? "http://127.0.0.1:8100";
const DCC_IOS_INSTALL = process.env.DCC_IOS_INSTALL !== "false";
const DCC_PHONE_LOCK = process.env.DCC_PHONE_LOCK;
// What tells a run why WDA is down (see wda-health.mjs): the WDA app's
// provisioning profile (default: the newest WDA device build in this
// account's Xcode DerivedData) and the log `dcc wda` writes, if any.
const DCC_WDA_PROFILE = process.env.DCC_WDA_PROFILE;
const DCC_WDA_LOG = process.env.DCC_WDA_LOG;
// How often the worker re-reads the profile to warn the admin before expiry.
const WDA_EXPIRY_CHECK_MS = 12 * 60 * 60 * 1000;

for (const [name, value] of Object.entries({
  DCC_CLI_PATH,
  AGENT_RUNS_URL,
  AGENT_RUNS_WORKER_TOKEN,
})) {
  if (!value) {
    console.error(`dcc-worker: missing required env var ${name}`);
    process.exit(1);
  }
}

// Run the task, then (sequentially — the same Ollama server serves both) judge
// its usability. A judge failure never fails the job: the run's result is
// posted as-is and the viewer shows the metrics without the model's reading.
// onTraceDir/onRunEnd let the loop report steps while dcc runs; the last
// report goes out before the judge, so the page shows every step meanwhile.
async function runAndAssess(job, { signal, onTraceDir, onRunEnd }) {
  const run = await runTarget(job, signal, onTraceDir);
  await onRunEnd?.();
  console.log(
    `dcc-worker: run ${job.agentRunId} (${job.targetInput}) -> ${run.status}${run.error ? `: ${run.error}` : ""}`,
  );
  // The judge reads the target line; name the app rather than its bundle id.
  const app = run.result?.app;
  const assessJob =
    app && typeof app.name === "string"
      ? { ...job, targetInput: `${app.name} (iOS app ${app.bundleId})` }
      : job;
  // A busy phone or an aborted run is not judged: there is nothing to judge.
  if (run.busy || signal.aborted) return run;
  let usability = null;
  try {
    usability = await assessUsability(assessJob, run, {
      enabled: ASSESS_USABILITY,
      ollamaUrl: OLLAMA_URL,
      apiKey: OLLAMA_API_KEY,
      model: DCC_JUDGE_MODEL,
    });
  } catch (err) {
    console.error(
      `dcc-worker: usability assessment failed for ${job.agentRunId}`,
      err,
    );
  }
  if (!usability || !run.result) return run;
  return { ...run, result: { ...run.result, usability } };
}

// Websites run in a browser on this machine; iOS targets run on the lab phone.
function runTarget(job, signal, onTraceDir) {
  const base = {
    dccCliPath: DCC_CLI_PATH,
    traceRoot: TRACE_ROOT,
    model: DCC_BRAIN_MODEL,
    signal,
    ...(onTraceDir ? { onTraceDir } : {}),
  };
  if (classifyTarget(job.targetInput)?.kind === "ios") {
    return runIosJob(job, {
      ...base,
      udid: DCC_IOS_UDID,
      wdaUrl: DCC_WDA_URL,
      install: DCC_IOS_INSTALL,
      wdaProfilePath,
      wdaLogPath: DCC_WDA_LOG ?? null,
      ...(DCC_PHONE_LOCK ? { lockPath: DCC_PHONE_LOCK } : {}),
    });
  }
  return runJob(job, base);
}

// SIGTERM/SIGINT (launchd stopping the service, Ctrl-C): stop dcc, put the
// current run back in the queue, and exit.
const shutdown = new AbortController();
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    console.log(`dcc-worker: ${sig} received; finishing up`);
    shutdown.abort();
  });
}

// A sleep that ends early on shutdown, so an idle worker exits at once.
function sleep(ms) {
  return new Promise((resolve) => {
    if (shutdown.signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      shutdown.signal.removeEventListener("abort", done);
      resolve();
    }
    shutdown.signal.addEventListener("abort", done);
  });
}

const api = createWorkerApi({
  baseUrl: AGENT_RUNS_URL,
  token: AGENT_RUNS_WORKER_TOKEN,
});
const iosEnabled = Boolean(DCC_IOS_UDID);
const wdaProfilePath = iosEnabled
  ? (DCC_WDA_PROFILE ?? (await findWdaProfile(process.env.HOME ?? "")))
  : null;

console.log(
  `dcc-worker: taking agent runs from ${new URL(AGENT_RUNS_URL).origin}; traces kept in ${TRACE_ROOT}`,
);
console.log(
  iosEnabled
    ? `dcc-worker: iOS targets enabled on device ${DCC_IOS_UDID} (WDA ${DCC_WDA_URL}, auto-install ${DCC_IOS_INSTALL ? "on" : "off"})`
    : "dcc-worker: iOS targets disabled (set DCC_IOS_UDID to the lab phone's udid to enable them)",
);

if (iosEnabled) {
  console.log(
    wdaProfilePath
      ? `dcc-worker: reading WDA's signature expiry from ${wdaProfilePath}`
      : "dcc-worker: no WDA profile found (set DCC_WDA_PROFILE); runs cannot be told that WDA's signature expired",
  );
  if (!DCC_WDA_LOG)
    console.log(
      "dcc-worker: DCC_WDA_LOG unset; runs cannot be told why WDA failed to start",
    );
}

// Warn in the log before WDA's signature expires, at start and twice a day.
async function checkWdaExpiry() {
  if (!wdaProfilePath) return;
  const notice = expiryNotice(await readProfileExpiry(wdaProfilePath));
  if (notice) console.log(`dcc-worker: ${notice}`);
}
if (iosEnabled) {
  await checkWdaExpiry();
  setInterval(checkWdaExpiry, WDA_EXPIRY_CHECK_MS).unref();
}

// A claimed run is handed back while the brain's server can't answer a
// short chat.
const checkBrain = () =>
  probeBrain({
    url: OLLAMA_URL,
    model: DCC_BRAIN_MODEL ?? DEFAULT_BRAIN_MODEL,
    ...(OLLAMA_API_KEY ? { apiKey: OLLAMA_API_KEY } : {}),
  });

await runWorkerLoop({
  api,
  checkBrain,
  runAndAssess,
  ios: iosEnabled,
  sleep,
  log: (line) => console.log(`dcc-worker: ${line}`),
  shutdown: shutdown.signal,
});
console.log("dcc-worker: stopped");
