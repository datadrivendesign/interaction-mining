# dcc-worker

Runs agent runs for the interaction-mining app on the lab Mac. It asks the
app for work over HTTPS (`/api/agent-runs/worker/...`) and opens no port of
its own. One run at a time:

1. **Claim** the oldest queued run and get a lease (2 minutes).
2. Run `dcc run` against the website or the lab iPhone, sending a
   **heartbeat** every 10 seconds. If the app says the lease is lost (or the
   run was stopped from its page), dcc is stopped. Every 5 seconds, the steps dcc has finished so far go to the app
   as **progress** (their reasons and actions, each new screenshot uploaded
   first), so the run page shows them while the run is going. Progress never
   fails a run; a screenshot it could not upload is sent at the end.
3. Judge the run's usability with the vision model (optional).
4. **Upload** each step's screenshot to S3 through a presigned link.
5. **Complete** the run with dcc's verdict and the trace (screenshot keys,
   not images).

If the phone is busy (the benchmark holds it), the run is **released** back
to the queue and the worker waits a minute. On SIGTERM or Ctrl-C, dcc is
stopped and the current run is released.

When WebDriverAgent does not answer, the iOS run fails with the reason if
the worker can tell: the profile's expiry date first, then the last problem
in the `dcc wda` log since WDA last started. Otherwise it says WDA is not
reachable. The worker also logs a warning from 2 days before the signature
expires (free Apple accounts expire every 7 days), at start and every 12 hours.
The log patterns are a best guess at Apple's wording until each problem has
been seen on the lab machine; add the real text to `wda-health.mjs` when it is.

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
| `DCC_WDA_PROFILE` | no | WDA's `embedded.mobileprovision`, read for its expiry date. Default: the newest WDA device build in this account's Xcode DerivedData. Another account's build needs this set to a copy the worker can read. |
| `DCC_WDA_LOG` | no | The file the output of `dcc wda` goes to. When set, a run that finds WDA down says why (an untrusted certificate, an expired signature, Developer Mode off, a locked phone). |

## Install on the lab Mac

The worker runs as its own standard (non-admin) account, `agentruns`, as a
LaunchDaemon: it starts at boot with nobody logged in, and is restarted if it
stops. Setting it up, and starting or stopping it, needs the admin account.
The files are in `deploy/`:

| File | Installed as | What it is |
|---|---|---|
| `start.sh` | stays in place | Loads the settings file, refusing one another account could read, then runs the worker. |
| `agent-runs-worker.plist` | `/Library/LaunchDaemons/local.agent-runs-worker.plist` | The LaunchDaemon. No secrets: every account can read it. |
| `env.example` | `~agentruns/.config/agent-runs-worker/env` (mode 600) | The settings, including the token. |
| `newsyslog.conf` | `/etc/newsyslog.d/agent-runs-worker.conf` | Weekly log rotation (Sundays 04:00). It restarts the worker, which releases any run in progress. |

Layout in the `agentruns` home folder: the worker in `app/dcc-worker`, a copy
of dcc in `dcc`, Node 22 in `node22`, traces in `traces`, the log in
`logs/worker.log`. Playwright's Chromium is installed per account, so the
`agentruns` account needs its own (`npx playwright install chromium` in `dcc`).

```sh
sudo launchctl bootstrap system /Library/LaunchDaemons/local.agent-runs-worker.plist  # start
sudo launchctl bootout system/local.agent-runs-worker                                 # stop
sudo launchctl kickstart -k system/local.agent-runs-worker                            # restart
sudo launchctl print system/local.agent-runs-worker | head -20                        # status
```

iOS is off in this setup: the phone's lock file has to be one every user of
the phone shares before the worker can take iOS runs.

## Run and test

```sh
node index.mjs          # with the settings above in the environment
node --test test/*.test.mjs
```

The tests need no phone, model or network: `test/fixtures/fake-dcc.mjs`
stands in for `dcc run`.
