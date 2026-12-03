# Deploying dcc-worker on D3PO

`dcc-worker` bridges interaction-mining's Capture Trace requests to a real
`dcc run` on D3PO. It never modifies the `dcc` repo — it only invokes its
built CLI as a subprocess.

## Prerequisites

1. `dcc` cloned and built on D3PO:
   ```bash
   git clone <dcc repo url> ~/dcc
   cd ~/dcc
   pnpm install
   pnpm -r build
   ```
   Confirm `~/dcc/cli/dist/cli.js` exists.

2. Ollama running on D3PO with the qwen model pulled (the worker passes
   `--model qwen3.8:27b` explicitly; override with the `DCC_BRAIN_MODEL`
   env var) and the vision model that judges usability after each run
   (default `gemma4:31b`, override with `DCC_JUDGE_MODEL`):
   ```bash
   ollama pull qwen3.8:27b
   ollama pull gemma4:31b
   ```
   On D3PO the benchmark's Ollama listens on **port 11435**, not the
   default 11434 — set `OLLAMA_URL=http://127.0.0.1:11435` (below). dcc's
   CLI reads the same variable, so one setting covers the crawl and the
   judge.

3. Node 20+ available on D3PO (no other dependencies — `dcc-worker` uses
   only Node built-ins).

4. `pm2` for process management (installed without root, e.g. via a
   user-local npm prefix or `npx pm2`).

## Deploy

```bash
# From this repo, on your machine:
scp -r scripts/dcc-worker d3po:~/dcc-worker

# On D3PO:
cd ~/dcc-worker
export DCC_CLI_PATH=$HOME/dcc/cli/dist/cli.js
export DCC_AUTH_TOKEN=<generate a long random secret, share it with whoever sets DCC_AUTH_TOKEN on the interaction-mining side>
export CALLBACK_BASE_URL=<the interaction-mining deployment's base URL, e.g. https://odim.example.edu>
export PORT=5050   # matches the LocalForward 5050 already in dev ~/.ssh/config for d3po
# optional: override the Ollama model tag the qwen brain runs (default qwen3.8:27b)
# export DCC_BRAIN_MODEL=qwen3.8:27b
# Ollama server for the crawl brain AND the usability judge (D3PO: 11435)
export OLLAMA_URL=http://127.0.0.1:11435
# optional: vision model for the usability assessment (default gemma4:31b);
# DCC_ASSESS_USABILITY=false skips the assessment
# export DCC_JUDGE_MODEL=gemma4:31b
# iOS targets on the lab iPhone (see "iOS targets" below). Unset = iOS
# requests are refused at dispatch with a clear error.
export DCC_IOS_UDID=<udid from `dcc devices`>
export DCC_WDA_URL=http://127.0.0.1:8100
# optional: DCC_IOS_INSTALL=false reports a missing app instead of installing it;
# DCC_PHONE_LOCK overrides the reservation file (default ~/.dcc/phone.lock)

pm2 start index.mjs --name dcc-worker \
  --env DCC_CLI_PATH="$DCC_CLI_PATH" \
  --env DCC_AUTH_TOKEN="$DCC_AUTH_TOKEN" \
  --env CALLBACK_BASE_URL="$CALLBACK_BASE_URL" \
  --env OLLAMA_URL="$OLLAMA_URL" \
  --env DCC_IOS_UDID="$DCC_IOS_UDID" \
  --env DCC_WDA_URL="$DCC_WDA_URL" \
  --env PORT="$PORT"

pm2 save   # persist across D3PO reboots (with pm2 startup configured once)
```

## Verify

```bash
curl http://localhost:5050/health
# {"ok":true}
```

From a machine that can reach D3PO on port 5050 (open the port, or keep
using an SSH LocalForward for now):

```bash
curl -X POST http://d3po.cs.illinois.edu:5050/dispatch \
  -H "Authorization: Bearer $DCC_AUTH_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"crawlRequestId":"smoketest","targetInput":"https://example.com","description":"find the pricing page"}'
# {"accepted":true}
```

Then check `~/.dcc/traces/crawl-smoketest-<ts>/result.json` on D3PO once the
run finishes, and confirm interaction-mining's `/api/crawl-requests/smoketest/complete`
received the callback (note: a real `crawlRequestId` must exist in the
database for the callback to update anything — the raw dispatch above is
just to confirm the worker itself runs end-to-end).

The same trace directory gets a `usability.json` once the judge has run:
deterministic metrics (steps, time, distinct screens, dead actions,
backtracks, lostness) plus the model's reading (task completion, ease 1–7,
obstacles, Nielsen-heuristic issues with a fix). The completion payload
carries it as `result.usability`, so the viewer shows it under the
"Usability" toggle. A judge failure is recorded in `usability.error` and
never fails the job.

## iOS targets (lab iPhone)

With `DCC_IOS_UDID` set, a request whose target is an iOS bundle id
(`com.spotify.client`) or an App Store link (`https://apps.apple.com/.../id<n>`)
runs on the phone instead of in a browser. For each such job the worker:

1. refuses while the phone is reserved — `~/.dcc/phone.lock` exists (the
   worker writes it for the length of its own job; the benchmark's
   `launch_phone.sh` refuses to start while it is there) or a
   `run_ios_bench_v*` process is alive — or while WebDriverAgent already
   holds a session (phone_remote, a benchmark run);
2. resolves the input through Apple's public lookup (`itunes.apple.com/lookup`)
   to get the track id, name and price;
3. checks `dcc apps list --target ios-device:<udid>`; when the app is not
   there and `DCC_IOS_INSTALL` is not `false`, writes a one-app list under
   `~/.dcc/traces/installs/` and runs `dcc apps install ... --no-wait`
   (free apps only; the phone must be unlocked, with no passcode, and free
   downloads must not ask for a password — see `dcc apps`), then re-reads
   the installed list;
4. launches the app with `xcrun devicectl device process launch
   --terminate-existing` and runs `dcc run --target ios-device:<udid>
   --wda-url $DCC_WDA_URL ...` with the same brain, step and time budget as
   a website.

Every refusal or failure is posted back as the request's error, in words a
labmate can act on ("is a paid app", "the lab phone is busy with a
benchmark run", "WebDriverAgent is not reachable ... (dcc wda)").

Prerequisites on D3PO: WebDriverAgent running and forwarded to
`DCC_WDA_URL` (the admin account runs `dcc wda --target ios-device:<udid>`
and keeps it up), Xcode's `devicectl` on PATH (`xcrun devicectl`), and the
phone paired with Developer Mode on. The worker never starts WDA itself.

## Known limitations (v1)

- In-memory queue only — a `dcc-worker` restart drops any queued/in-flight
  job. The corresponding `CrawlRequest` stays at `DISPATCHED` with no
  automatic recovery; needs manual follow-up.
- Single concurrency — one `dcc run` at a time, by design (shared compute).
- One phone, shared with the benchmark — iOS requests are refused (not
  queued) while it is reserved; the labmate resubmits later.
- Android app targets are stored but not run: there is no Android device
  runner yet.
- No TLS/reverse proxy in front of this yet — plaintext HTTP secured only
  by the bearer token. Fine for a first working version; revisit before
  wider exposure.
