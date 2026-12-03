# iOS app targets for Capture Trace — design spec

Date: 2026-12-03
Status: implemented on `feature/capture-trace` (plan record per AGENTS.md;
see "Risk labels" and "Test checklist")

## Problem

Labmates want to type an app id and a task and get a trace back. The form
accepted app targets but nothing ran them: only website URLs reached the
dcc-worker, and a Play Store app sat `QUEUED` for ever. The lab has one
iPhone wired to D3PO through dcc (the benchmark drives it by bundle id), so
iOS apps are the ones we can actually run.

## Decision: no schema change, the worker decides

The owner asked that the shared Prisma schema stay untouched. So an iOS app
request is stored exactly like a website — a `CrawlRequest` row with
`targetType: URL` and the raw input in `targetInput` — and the worker tells
the two apart from the input itself:

| input | classified as | runs where |
|---|---|---|
| `https://…` (not a store listing, not a private host) | web | browser on D3PO, as before |
| `com.spotify.client` (reverse-DNS bundle id) | ios, by bundle id | lab iPhone |
| `https://apps.apple.com/…/id324684580` | ios, by track id | lab iPhone |
| Play Store link / package name | Android app (App row, `PLAY_STORE_APP`) | not run yet |

The classifier lives in `scripts/dcc-worker/target.mjs`, mirrored for the app
in `src/lib/crawl-target.ts`.

## Install if missing, then run

For an iOS job the worker (`scripts/dcc-worker/ios-runner.mjs`):

1. **Refuses while the phone is in use.** A reservation file
   (`~/.dcc/phone.lock`), a live `run_ios_bench_v*` process, or a
   WebDriverAgent session already open (phone_remote or a run) each end the
   job with a plain error; the worker writes the lock for its own job and
   removes it after. The benchmark's `launch_phone.sh` honours the same file.
   WDA serves one session, and a new one silently replaces the old, so this
   check is what keeps a labmate's request from hijacking a benchmark task.
2. **Resolves the app** through Apple's public lookup
   (`itunes.apple.com/lookup?bundleId=…` or `?id=…`): track id (the installer
   needs it), name, price.
3. **Checks it is installed** with `dcc apps list` (devicectl, the ground
   truth). If not: paid apps and `DCC_IOS_INSTALL=false` stop here; otherwise
   a one-app list goes to `dcc apps install --no-wait`, the installer's
   results JSONL is read for the outcome, and the installed list is re-read
   before continuing.
4. **Launches** the app with `xcrun devicectl device process launch
   --terminate-existing` (no WDA session involved) and runs the ordinary
   `dcc run --target ios-device:<udid> --wda-url …` with the same brain, step
   and time budget as a website. The trace, screenshots, usability
   assessment and callback are unchanged; `result.app` carries the resolved
   bundle id, name, track id and whether the worker installed it.

Only dcc's built CLI and Apple's tools are called; the dcc repo is not
modified.

## App side (additive, no schema)

- The form gets a three-way choice — Website / iOS app / Android app — with
  the label, placeholder and hint changing per kind. The choice exists for
  one reason: a bundle id has the same shape as an Android package name, and
  the old auto-detect would have looked it up on the Play Store (and, for ids
  that exist on both stores, saved it as an Android app that never runs).
- `createCrawlRequest` takes an optional `targetKind`. iOS requires a bundle
  id or App Store link, Website requires an http(s) URL, Android requires a
  Play Store hit; omitted keeps the old auto-detect for existing callers.
- The viewer labels URL rows "Website" or "iOS app" and only renders the
  target as a link when it is one; the queued copy now says Android apps are
  the ones not run yet.

## Files

- `scripts/dcc-worker/target.mjs` (new), `ios-runner.mjs` (new),
  `server.mjs` (classifier + `iosEnabled`), `job-runner.mjs`
  (`buildRunArgs` with a phone target), `index.mjs` (routing + env),
  `DEPLOY.md` (iOS section), `test/target.test.mjs`,
  `test/ios-runner.test.mjs` (new), `test/server.test.mjs`,
  `test/job-runner.test.mjs`
- `src/lib/crawl-target.ts` (new), `src/lib/actions/crawl-request.ts`,
  `src/app/(signed-in)/capture-trace/capture-trace-client.tsx`,
  `src/app/(signed-in)/crawl-requests/[crawlRequestId]/components/crawl-trace-viewer.tsx`
- DesignLM `benchmark/ios/d3po/launch_phone.sh` (phone lock check)

## Risk labels

- UI: `Frontend` — the form gains a kind selector; the viewer's badge and
  target link change for URL rows. Existing requests render as before.
- API: `None` — no new routes; the create action accepts one optional field.
- Data Model: `None` — no Prisma change; iOS requests are URL-type rows.
- Dependencies: `None` — Node built-ins only; Apple's lookup is a public
  endpoint called from D3PO.

## Not in this change

1. **Android apps** still need a device runner (emulator or phone); they
   are stored and labelled honestly as not run.
2. **Queueing behind the phone.** A busy phone refuses rather than waits;
   a durable queue would need the worker to persist jobs (it is in-memory
   today).
3. **Sign-in walls.** The agent never receives credentials. An app that
   needs an account will end as `needs_help` or `infeasible`; signing the
   lab persona in on the phone is a manual step between runs, as for the
   benchmark.

## Test checklist

Automated (run): `node --test test/*.test.mjs` in `scripts/dcc-worker`
(55 tests: classifier, server accept/refuse, phone args, the runner's
installed / install / paid / install-off / reserved / benchmark-busy /
WDA-down / WDA-busy / launch-failure / App-Store-link / no-phone paths);
`npx tsc --noEmit` (only the pre-existing `_prisma.config.ts` error);
`npx eslint` on the changed app files.

Manual (needs D3PO reachable, the worker redeployed with `DCC_IOS_UDID`,
WDA up, no benchmark running):
- **Installed app [Local + worker]:** iOS kind, `org.wikimedia.wikipedia`
  (on the phone from the benchmark), task "search for Urbana"; the viewer
  shows phone screenshots, the "iOS app" badge, and the Usability toggle.
- **Missing free app [Local + worker]:** an App Store link for a free app
  not on the phone; the worker log shows the install, the request completes,
  `~/.dcc/traces/installs/` holds the list and its results JSONL.
- **Paid app:** the request fails with "is a paid app".
- **Phone busy:** start a benchmark task (or `touch ~/.dcc/phone.lock`),
  submit; the request fails with the busy/reserved message; the benchmark
  task is undisturbed.
- **Benchmark launcher:** with the worker mid-job, `launch_phone.sh`
  refuses with the reservation message.
- **Wrong input:** iOS kind with `spotify` → inline error, nothing created.
- **Viewer, old rows:** a website trace from before still shows its link.
- **Viewport 360px:** the three-way selector wraps without horizontal scroll.
