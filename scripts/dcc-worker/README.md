# dcc-worker

Runs agent runs for the interaction-mining app on the lab Mac. It asks the
app for work over HTTPS (`/api/agent-runs/worker/...`) and opens no port of
its own. One run at a time:

1. **Claim** the oldest queued run and get a lease (2 minutes).
2. Run `dcc run` against the website or the lab iPhone, sending a
   **heartbeat** every 30 seconds. If the app says the lease is lost, dcc is
   stopped.
3. Judge the run's usability with the vision model (optional).
4. **Upload** each step's screenshot to S3 through a presigned link.
5. **Complete** the run with dcc's verdict and the trace (screenshot keys,
   not images).

If the phone is busy (the benchmark holds it), the run is **released** back
to the queue and the worker waits a minute. On SIGTERM or Ctrl-C, dcc is
stopped and the current run is released.

Every run's trace folder stays under `DCC_TRACE_ROOT`: that is the lab's
local backup copy. The worker never deletes it.

## Settings

| Variable | Required | What it is |
|---|---|---|
| `AGENT_RUNS_URL` | yes | The app, e.g. `https://<lab app domain>` (http only for `localhost`). |
| `AGENT_RUNS_WORKER_TOKEN` | yes | Same value as the app's `AGENT_RUNS_WORKER_TOKEN`, at least 32 characters. Keep it in a file only the worker's account can read. |
| `DCC_CLI_PATH` | yes | Path to dcc's built `cli/dist/cli.js`. |
| `DCC_TRACE_ROOT` | no | Where trace folders go. Default `~/.dcc/traces`. |
| `OLLAMA_URL` | no | Ollama server for dcc and the judge. Default `http://localhost:11434`. |
| `DCC_BRAIN_MODEL` | no | dcc's planner model. Default `qwen3.8:27b`. |
| `DCC_JUDGE_MODEL` | no | Usability judge model. Default `gemma4:31b`. |
| `DCC_ASSESS_USABILITY` | no | `false` skips the judge. |
| `DCC_IOS_UDID` | no | The lab iPhone's udid. Unset means websites only. |
| `DCC_WDA_URL` | no | WebDriverAgent. Default `http://127.0.0.1:8100`. |
| `DCC_IOS_INSTALL` | no | `false` stops the worker installing missing free apps. |
| `DCC_PHONE_LOCK` | no | Lock file that reserves the phone. Default `~/.dcc/phone.lock`; every worker and the benchmark sharing the phone must use the same file. |

## Run and test

```sh
node index.mjs          # with the settings above in the environment
node --test test/*.test.mjs
```

The tests need no phone, model or network: `test/fixtures/fake-dcc.mjs`
stands in for `dcc run`.
