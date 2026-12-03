import { runJob } from "./job-runner.mjs";
import { assessUsability } from "./usability.mjs";
import { postCompletion } from "./callback.mjs";
import { JobQueue } from "./queue.mjs";
import { createDccWorkerServer } from "./server.mjs";

const PORT = Number(process.env.PORT ?? 5050);
const DCC_CLI_PATH = process.env.DCC_CLI_PATH;
const DCC_AUTH_TOKEN = process.env.DCC_AUTH_TOKEN;
const CALLBACK_BASE_URL = process.env.CALLBACK_BASE_URL;
const TRACE_ROOT = process.env.DCC_TRACE_ROOT ?? `${process.env.HOME}/.dcc/traces`;
// Ollama model tag for the qwen brain; runJob defaults it when unset.
const DCC_BRAIN_MODEL = process.env.DCC_BRAIN_MODEL;
// Ollama server. The same OLLAMA_URL reaches the `dcc run` child (dcc's CLI
// reads it) and the usability judge below, so one setting covers both.
const OLLAMA_URL = process.env.OLLAMA_URL ?? "http://localhost:11434";
// Vision model that assesses usability after each run; set
// DCC_ASSESS_USABILITY=false to skip the assessment entirely.
const DCC_JUDGE_MODEL = process.env.DCC_JUDGE_MODEL ?? "gemma4:31b";
const ASSESS_USABILITY = process.env.DCC_ASSESS_USABILITY !== "false";

for (const [name, value] of Object.entries({ DCC_CLI_PATH, DCC_AUTH_TOKEN, CALLBACK_BASE_URL })) {
  if (!value) {
    console.error(`dcc-worker: missing required env var ${name}`);
    process.exit(1);
  }
}

// Run the crawl, then (sequentially — the same Ollama server serves both) judge
// its usability. A judge failure never fails the job: the run's result is
// posted as-is and the viewer shows the metrics without the model's reading.
async function runAndAssess(job) {
  const run = await runJob(job, { dccCliPath: DCC_CLI_PATH, traceRoot: TRACE_ROOT, model: DCC_BRAIN_MODEL });
  let usability = null;
  try {
    usability = await assessUsability(job, run, {
      enabled: ASSESS_USABILITY,
      ollamaUrl: OLLAMA_URL,
      model: DCC_JUDGE_MODEL,
    });
  } catch (err) {
    console.error(`dcc-worker: usability assessment failed for ${job.crawlRequestId}`, err);
  }
  if (!usability || !run.result) return run;
  return { ...run, result: { ...run.result, usability } };
}

const queue = new JobQueue({
  runJob: runAndAssess,
  postCompletion: (job, result) =>
    postCompletion(job, result, { callbackBaseUrl: CALLBACK_BASE_URL, authToken: DCC_AUTH_TOKEN }),
  onError: (job, err) => {
    console.error(`dcc-worker: job ${job.crawlRequestId} failed`, err);
  },
});

const server = createDccWorkerServer({
  authToken: DCC_AUTH_TOKEN,
  enqueue: (job) => queue.enqueue(job),
});

server.listen(PORT, () => {
  console.log(`dcc-worker listening on :${PORT}`);
});
