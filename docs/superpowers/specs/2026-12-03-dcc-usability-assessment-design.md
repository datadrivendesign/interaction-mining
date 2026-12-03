# DCC usability assessment — design spec

Date: 2026-12-03
Status: implemented on `feature/capture-trace` (this document is the plan
record the repo's AGENTS.md asks for; see "Risk labels" and "Test
checklist" at the end)

## Problem

A labmate submits an app or website plus a task on the Capture Trace tab.
The dcc-worker on D3PO runs `dcc run`, posts the result back, and the viewer
page shows the screenshot sequence with the agent's reasoning per step. That
answers "what did the agent do", not "how usable was the interface": there
is no completion verdict independent of the agent's own claim, no ease
rating, no efficiency reference, and no feedback a designer could act on.

## Goal

After every run, return the usability measures a lab reader expects and the
feedback to fix what blocked the task, and show both behind a toggle on the
trace viewer. The agent's trace is the input; nothing in `dcc` changes.

## What "usability" means here

Two layers, kept apart so each can be trusted on its own terms:

| Layer | Source | Measures |
|---|---|---|
| **Metrics** (deterministic) | read off the trace directory by `scripts/dcc-worker/usability.mjs` | outcome and completion; time on task (session start to last frame plus its think time) and think time; steps and UI actions; screens visited and distinct screens (frame locator + semantic-tree hash); dead actions (no screen change); repeated identical actions; backtracks (return to an earlier screen); driver execution failures; agent findings; help requested |
| **Judge** (model) | one Ollama `/api/chat` call to a vision model (default `gemma4:31b`) with the task, every step's reasoning/action, and the step screenshots | task completed yes/partial/no with rationale; Single Ease Question 1–7 with rationale; minimum screens and minimum steps a competent first-time user would need; obstacles (step + kind); issues tagged with one of Nielsen's ten heuristics, a severity 0–4, the step, the problem and a concrete fix; strengths; a short summary |

Derived from both: **lostness** (Smith 1996), `sqrt((N/S − 1)² + (R/N − 1)²)`
with N distinct screens, S screens visited, R the judge's minimum screens;
under 0.4 reads as not lost, over 0.5 as lost. Also **excess steps** =
actions − minimum steps.

The judge is told to judge the interface, not the agent, and to report only
design problems as issues. Its output is normalized (clamped ranges,
heuristic ids mapped from names, non-object entries dropped) and sorted by
severity. The panel labels it an automated first pass; SUS and other
questionnaire measures need human participants and are deliberately absent.

## Architecture

```
dcc-worker (D3PO)
  runJob()  -> dcc run ... -> result.json (+ screenshots as base64 on steps)
  assessUsability(job, run)
     readStepArtifacts: steps/NNNN/{frame.json, execution.json}
     computeMetrics
     judgeUsability: POST $OLLAMA_URL/api/chat {model, format:"json",
                     images:[...screenshots...]}   (two attempts, 15 min cap)
     -> <traceDir>/usability.json
  postCompletion: result.usability rides along in the existing payload

interaction-mining
  POST /api/crawl-requests/[id]/complete
     zod: result.usability optional {metrics, judge|null, model, error}
     stored verbatim inside the S3 result.json (no schema change)
  getCrawlTrace -> trace.usability (S3 result.json, else disk result.json,
                   else <traceDir>/usability.json sidecar, else null)
  /crawl-requests/[id]
     header: "Usability" Switch (shown only when an assessment exists)
     UsabilityPanel: outcome + ease badges, six metric tiles, completion /
       ease / summary / strengths, obstacles, "Feedback: issues to fix"
       with severity + heuristic + step chip that jumps the viewer to it
     timeline: an "issue" badge on steps the judge pointed at
```

The assessment runs sequentially after the crawl on the same Ollama server
(the queue is single-concurrency, so the two never contend). `OLLAMA_URL`
is read by both dcc's CLI and the judge; on D3PO it is
`http://127.0.0.1:11435`. `DCC_ASSESS_USABILITY=false` turns the judge off;
a judge failure never fails the job (metrics still post, with
`usability.error`).

## Files

- `scripts/dcc-worker/usability.mjs` (new), `scripts/dcc-worker/test/usability.test.mjs` (new, 13 tests)
- `scripts/dcc-worker/index.mjs` (wire `runAndAssess`), `scripts/dcc-worker/DEPLOY.md` (env vars)
- `src/lib/actions/crawl-request.ts` (usability types, loaders, sidecar fallback)
- `src/app/api/crawl-requests/[crawlRequestId]/complete/route.ts` (zod for `result.usability`)
- `src/app/(signed-in)/crawl-requests/[crawlRequestId]/components/usability-panel.tsx` (new)
- `src/app/(signed-in)/crawl-requests/[crawlRequestId]/components/crawl-trace-viewer.tsx` (toggle, panel, step badges, queued copy for app targets)

## Risk labels

- UI: `None` beyond the new panel and toggle; existing viewer behaviour unchanged when no assessment exists.
- API: `Backend` — the completion route accepts one more optional field; invalid shapes are rejected with 400 as before.
- Data Model: `None` — no Prisma change; the assessment lives in the S3 `result.json` (or the trace directory on disk).
- Dependencies: `None` — the worker still uses Node built-ins only.

## Not in this change (decisions for the owner)

1. **App targets.** The form accepts Play Store apps, but the worker only
   runs website URLs; app requests stay `QUEUED` and the viewer now says so.
   Running them needs a device runner on D3PO (the benchmark's
   `run_ios_bench` wiring of dcc's library API with `driver.launch(bundleId)`
   for the lab iPhone, or the Android emulator path) plus, for iOS, an
   `APP_STORE_APP` value on `CrawlTargetType` — a schema change that needs an
   explicit `AB`.
2. **Human reference.** The judge's "minimum screens/steps" is a model
   estimate. Where a human recording of the same task exists (ODIM
   captures), its route length is the better reference; wiring that in
   belongs with the benchmark's judge-validation work, not here.
3. **Judge validation.** No pilot number from this panel should be reported
   as a finding until the judge has been checked against hand labels.

## Test checklist

Automated (run):
- `scripts/dcc-worker`: `node --test test/*.test.mjs` — queue, server,
  callback, job-runner and the new usability tests.
- `npx tsc --noEmit` — only the pre-existing `_prisma.config.ts` error remains.
- `npx eslint` on the changed app files.
- Metrics and prompt built from a real local trace in `~/.dcc/traces/`.

Manual (needs D3PO reachable and the worker redeployed):
- **Happy path [Amplify dev or Local + worker]:** submit a public URL +
  task; after completion the viewer shows the Usability toggle on, six
  tiles, the ease dots, and at least the summary; clicking a step chip in
  an issue selects that step.
- **Judge down [Local + worker]:** stop Ollama's judge model (or set a bad
  `DCC_JUDGE_MODEL`); the run still completes, the panel shows the metrics
  and the amber "assessment is missing" note.
- **Older trace [Local]:** open a crawl completed before this change; no
  toggle, viewer unchanged.
- **App target [Local]:** submit a Play Store package; the queued state
  explains that app targets are not run automatically yet.
- **Viewport 360px:** tiles wrap to two columns, issue cards stack, no
  horizontal scroll.
- **Persistence:** refresh mid-view; the toggle resets to on (it is view
  state only).
