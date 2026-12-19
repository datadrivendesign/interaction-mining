#!/usr/bin/env node
// Keeps the worker's copy of dcc on the tip of a branch (normally `main`).
//
// The worker starts a fresh `dcc run` for every agent run, from
// DCC_CLI_PATH. That path goes through one symlink, and this script moves the
// symlink: a new commit on the branch is built in a folder of its own, checked,
// and only then does the link point at it. So:
//
//   - a merge reaches the lab Mac within one timer interval, with nobody
//     logging in;
//   - a run in progress keeps the folder it started from (Node resolves the
//     link once, at start), and the next run uses the new one: the worker is
//     never restarted;
//   - a commit that does not build, or lacks a flag the worker passes, is
//     never switched to. It is remembered and not rebuilt every interval;
//   - going back is one command (`--rollback`): the previous folder is still
//     there.
//
// Like the worker, it only reaches out: `git ls-remote` and `git fetch` to
// the repository, nothing listens. Run by launchd every few minutes (see
// dcc-update.plist); every run is one check.
//
//   node update-dcc.mjs            check once; build and switch if there is a new commit
//   node update-dcc.mjs --status   what is live, what came before, what is being skipped
//   node update-dcc.mjs --rollback point the link at the previous build and skip the one left
//   node update-dcc.mjs --retry    forget the skipped commits (after fixing what broke them)
//   node update-dcc.mjs --adopt    first install: move the hand-copied dcc folder under
//                                  releases/ and replace it with the link (worker stopped)
//
// Settings are environment variables (deploy/update.env.example).

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Flags the worker passes to `dcc run` (job-runner.mjs buildRunArgs). */
export const WORKER_FLAGS = Object.freeze([
  "--target",
  "--url",
  "--wda-url",
  "--app",
  "--app-name",
  "--goal",
  "--brain",
  "--model",
  "--trace-dir",
  "--max-steps",
  "--max-ms",
  "--verify-done",
  "--auto-answer",
]);

const DEFAULT_STEP_TIMEOUT_MS = 20 * 60 * 1000;
const DEFAULT_RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
const SHA = /^[0-9a-f]{40}$/;

export class UpdateError extends Error {}

/** Settings from the environment, with the lab Mac's defaults. */
export function loadConfig(env = process.env) {
  const home = env.HOME ?? os.homedir();
  const repo = (env.DCC_UPDATE_REPO ?? "").trim();
  if (repo === "") {
    throw new UpdateError(
      "DCC_UPDATE_REPO is not set (the dcc repository's git URL)",
    );
  }
  const keep = Number(env.DCC_UPDATE_KEEP ?? 3);
  const timeout = Number(
    env.DCC_UPDATE_STEP_TIMEOUT_MS ?? DEFAULT_STEP_TIMEOUT_MS,
  );
  const flags = env.DCC_UPDATE_REQUIRED_FLAGS;
  const retryAfter = Number(
    env.DCC_UPDATE_RETRY_AFTER_MS ?? DEFAULT_RETRY_AFTER_MS,
  );
  return {
    repo,
    branch: (env.DCC_UPDATE_BRANCH ?? "main").trim() || "main",
    root: env.DCC_UPDATE_ROOT ?? path.join(home, "dcc-releases"),
    link: env.DCC_UPDATE_LINK ?? path.join(home, "dcc"),
    keep: Number.isInteger(keep) && keep >= 2 ? keep : 3,
    sshKey: (env.DCC_UPDATE_SSH_KEY ?? "").trim() || null,
    install: env.DCC_UPDATE_INSTALL ?? "pnpm install --frozen-lockfile",
    build: env.DCC_UPDATE_BUILD ?? "pnpm build",
    // dcc pins its pnpm version (package.json "packageManager") and its build
    // script calls `pnpm` again from inside. With this on, the updater makes
    // its own `pnpm` command through Node's corepack and puts it first on the
    // PATH, so every call, the inner ones too, gets the pinned version
    // whatever else is installed on the machine. "0" uses the PATH as it is.
    pnpmShims: (env.DCC_UPDATE_PNPM_SHIMS ?? "1").trim() !== "0",
    // A commit whose build failed is tried again after this long: the cause
    // may have been the machine (the package registry down), not the commit.
    retryAfterMs:
      Number.isFinite(retryAfter) && retryAfter >= 0
        ? retryAfter
        : DEFAULT_RETRY_AFTER_MS,
    // An extra command a build must pass before it goes live, e.g. the unit
    // tests. Empty: the build and the flag check are the gate.
    check: (env.DCC_UPDATE_CHECK ?? "").trim(),
    requiredFlags:
      flags !== undefined
        ? flags.split(/\s+/).filter((f) => f !== "")
        : [...WORKER_FLAGS],
    stepTimeoutMs:
      Number.isFinite(timeout) && timeout > 0
        ? timeout
        : DEFAULT_STEP_TIMEOUT_MS,
  };
}

const paths = (cfg) => ({
  releases: path.join(cfg.root, "releases"),
  mirror: path.join(cfg.root, "mirror.git"),
  state: path.join(cfg.root, "state.json"),
  lock: path.join(cfg.root, "lock"),
  bin: path.join(cfg.root, "bin"),
});

/**
 * Run a command, capturing what it prints. Never throws for a non-zero exit:
 * the caller decides what a failure means.
 * @returns {Promise<{code: number, out: string}>}
 */
export function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    const add = (chunk) => {
      out += chunk;
      // A build can print megabytes; the tail is what explains a failure.
      if (out.length > 200_000) out = out.slice(-100_000);
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const timer =
      opts.timeoutMs !== undefined
        ? setTimeout(() => {
            out += `\n[stopped after ${Math.round(opts.timeoutMs / 1000)} s]`;
            child.kill("SIGKILL");
          }, opts.timeoutMs)
        : null;
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      resolve({ code: 127, out: `${out}${err.message}` });
    });
    child.on("close", (code, signal) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? (signal ? 137 : 1), out });
    });
  });
}

function gitEnv(cfg) {
  if (cfg.sshKey === null) return process.env;
  return {
    ...process.env,
    // Only this key, and never a password prompt: nobody is at the keyboard.
    GIT_SSH_COMMAND: `ssh -i "${cfg.sshKey}" -o IdentitiesOnly=yes -o BatchMode=yes`,
  };
}

const lastLines = (text, n = 12) =>
  text.trim().split("\n").slice(-n).join("\n");

export async function readState(cfg) {
  try {
    const s = JSON.parse(await fs.readFile(paths(cfg).state, "utf8"));
    return {
      current: s.current ?? null,
      previous: s.previous ?? null,
      // { sha, at, why, hold }: hold = left by a rollback, never retried on
      // a timer; otherwise retried after cfg.retryAfterMs.
      skip: Array.isArray(s.skip)
        ? s.skip.filter((e) => e && typeof e.sha === "string")
        : [],
      history: Array.isArray(s.history) ? s.history : [],
    };
  } catch {
    return { current: null, previous: null, skip: [], history: [] };
  }
}

async function writeState(cfg, state) {
  const file = paths(cfg).state;
  await fs.writeFile(`${file}.tmp`, `${JSON.stringify(state, null, 2)}\n`);
  await fs.rename(`${file}.tmp`, file);
}

/** Where the link points now: a release name, or null. Throws if it is a real folder. */
export async function linkTarget(cfg) {
  let st;
  try {
    st = await fs.lstat(cfg.link);
  } catch {
    return null;
  }
  if (!st.isSymbolicLink()) {
    throw new UpdateError(
      `${cfg.link} is a real folder, not a link. Stop the worker and run this ` +
        `script once with --adopt: it keeps that folder as the first release ` +
        `and puts the link in its place.`,
    );
  }
  return path.basename(await fs.readlink(cfg.link));
}

/** Point the link at a release in one step (a rename over the old link). */
async function switchLink(cfg, name) {
  const tmp = `${cfg.link}.new-${process.pid}`;
  await fs.rm(tmp, { force: true });
  await fs.symlink(path.join(paths(cfg).releases, name), tmp);
  await fs.rename(tmp, cfg.link);
}

/**
 * One updater at a time. A lock older than two step timeouts belongs to a run
 * that died (a reboot mid-build) and is taken over.
 */
async function takeLock(cfg, now) {
  const lock = paths(cfg).lock;
  await fs.mkdir(cfg.root, { recursive: true });
  try {
    await fs.mkdir(lock);
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
    const age = now() - (await fs.stat(lock)).mtimeMs;
    if (age < 2 * cfg.stepTimeoutMs) return false;
    await fs.rm(lock, { recursive: true, force: true });
    await fs.mkdir(lock);
  }
  await fs.writeFile(path.join(lock, "pid"), `${process.pid}\n`);
  return true;
}

const dropLock = (cfg) =>
  fs.rm(paths(cfg).lock, { recursive: true, force: true });

/** The commit the branch is on, asked of the repository itself. */
export async function remoteSha(cfg) {
  const ref = `refs/heads/${cfg.branch}`;
  const r = await run("git", ["ls-remote", cfg.repo, ref], {
    env: gitEnv(cfg),
    timeoutMs: 60_000,
  });
  if (r.code !== 0) {
    throw new UpdateError(
      `cannot reach ${cfg.repo}: ${lastLines(r.out, 3) || `git exited ${r.code}`}`,
    );
  }
  const sha = r.out.trim().split(/\s+/)[0] ?? "";
  if (!SHA.test(sha)) {
    throw new UpdateError(`${cfg.repo} has no branch ${cfg.branch}`);
  }
  return sha;
}

/** Check the commit out into a folder of its own, from a local mirror of the branch. */
async function exportCommit(cfg, sha, dir) {
  const { mirror } = paths(cfg);
  const env = gitEnv(cfg);
  try {
    await fs.access(mirror);
  } catch {
    const init = await run("git", ["init", "--bare", "--quiet", mirror], {
      env,
    });
    if (init.code !== 0) return init;
  }
  const fetch = await run(
    "git",
    [
      "--git-dir",
      mirror,
      "fetch",
      "--quiet",
      "--force",
      cfg.repo,
      `+refs/heads/${cfg.branch}:refs/heads/${cfg.branch}`,
    ],
    { env, timeoutMs: cfg.stepTimeoutMs },
  );
  if (fetch.code !== 0) return fetch;
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  return run(
    "git",
    [
      "--git-dir",
      mirror,
      "--work-tree",
      dir,
      "checkout",
      "--force",
      sha,
      "--",
      ".",
    ],
    { env, timeoutMs: cfg.stepTimeoutMs },
  );
}

/** Flags the worker passes that this build's `dcc --help` does not mention. */
export function missingFlags(helpText, required) {
  return required.filter(
    (flag) =>
      !new RegExp(
        `(^|[^\\w-])${flag.replace(/[-]/g, "\\-")}([^\\w-]|$)`,
        "m",
      ).test(helpText),
  );
}

/**
 * Build a commit and decide whether it may go live.
 * @returns {Promise<{ok: true} | {ok: false, step: string, why: string}>}
 */
async function buildAndCheck(cfg, sha, dir, log) {
  const { bin } = paths(cfg);
  const env = cfg.pnpmShims
    ? {
        ...process.env,
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
        // corepack would otherwise stop and ask before its first download
        COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
      }
    : process.env;
  const sh = (command) => () =>
    run("sh", ["-c", command], { cwd: dir, env, timeoutMs: cfg.stepTimeoutMs });
  const steps = [["checkout", () => exportCommit(cfg, sha, dir)]];
  if (cfg.pnpmShims) {
    steps.push([
      "tools",
      async () => {
        await fs.mkdir(bin, { recursive: true });
        return run("corepack", ["enable", "--install-directory", bin, "pnpm"], {
          env,
          timeoutMs: 60_000,
        });
      },
    ]);
  }
  steps.push(["install", sh(cfg.install)], ["build", sh(cfg.build)]);
  if (cfg.check !== "") steps.push(["check", sh(cfg.check)]);
  for (const [name, step] of steps) {
    log(`${sha.slice(0, 7)}: ${name}…`);
    const r = await step();
    if (r.code !== 0) {
      return {
        ok: false,
        step: name,
        why: lastLines(r.out) || `exit ${r.code}`,
      };
    }
  }
  const cli = path.join(dir, "cli", "dist", "cli.js");
  const help = await run(process.execPath, [cli, "--help"], {
    cwd: dir,
    timeoutMs: 60_000,
  });
  if (help.code !== 0) {
    return {
      ok: false,
      step: "start",
      why: `dcc --help exited ${help.code}: ${lastLines(help.out, 5)}`,
    };
  }
  const missing = missingFlags(help.out, cfg.requiredFlags);
  if (missing.length > 0) {
    return {
      ok: false,
      step: "flags",
      why: `this dcc does not have ${missing.join(", ")}, which the worker passes`,
    };
  }
  return { ok: true };
}

/** Delete old builds: keep the live one, the one before it, and the newest up to `keep`. */
async function prune(cfg, state, log) {
  const { releases } = paths(cfg);
  const names = (await fs.readdir(releases)).filter((n) => SHA.test(n));
  const dated = await Promise.all(
    names.map(async (n) => ({
      n,
      t: (await fs.stat(path.join(releases, n))).mtimeMs,
    })),
  );
  dated.sort((a, b) => b.t - a.t);
  const keep = new Set([state.current, state.previous]);
  for (const { n } of dated) {
    if (keep.size >= cfg.keep) break;
    keep.add(n);
  }
  for (const { n } of dated) {
    if (keep.has(n)) continue;
    await fs.rm(path.join(releases, n), { recursive: true, force: true });
    log(`removed old build ${n.slice(0, 7)}`);
  }
}

/**
 * One check. Builds and switches when the branch has a commit that is not
 * live and is not being skipped.
 * @returns {Promise<{action: "up-to-date"|"deployed"|"failed"|"skipped"|"busy", sha?: string, why?: string}>}
 */
export async function runUpdate(cfg, deps = {}) {
  const log = deps.log ?? (() => {});
  const now = deps.now ?? Date.now;
  const live = await linkTarget(cfg);
  if (!(await takeLock(cfg, now))) return { action: "busy" };
  try {
    const sha = await remoteSha(cfg);
    const state = await readState(cfg);
    if (live === sha) {
      if (state.current !== sha)
        await writeState(cfg, { ...state, current: sha });
      return { action: "up-to-date", sha };
    }
    const skipped = state.skip.find((e) => e.sha === sha);
    if (
      skipped !== undefined &&
      (skipped.hold === true ||
        now() - Date.parse(skipped.at) < cfg.retryAfterMs)
    ) {
      return { action: "skipped", sha };
    }

    const dir = path.join(paths(cfg).releases, sha);
    log(
      `${cfg.branch} is at ${sha.slice(0, 7)}; live is ${live ? live.slice(0, 7) : "nothing"}`,
    );
    const verdict = await buildAndCheck(cfg, sha, dir, log);
    if (!verdict.ok) {
      await fs.rm(dir, { recursive: true, force: true });
      // Fetching the code or setting up the tools failing says nothing about
      // the commit: try again at the next check. Anything later is remembered.
      const machine = verdict.step === "checkout" || verdict.step === "tools";
      if (!machine) {
        await writeState(cfg, {
          ...state,
          skip: [
            ...state.skip.filter((e) => e.sha !== sha),
            {
              sha,
              at: new Date(now()).toISOString(),
              why: verdict.step,
              hold: false,
            },
          ].slice(-20),
        });
      }
      log(
        `${sha.slice(0, 7)} NOT deployed: ${verdict.step} failed. The worker stays on ` +
          `${live ? live.slice(0, 7) : "what it had"}. ` +
          (machine
            ? "It is tried again at the next check."
            : `It is tried again in ${Math.round(cfg.retryAfterMs / 3_600_000)} h, on a new commit, or after --retry.`) +
          `\n${verdict.why}`,
      );
      return { action: "failed", sha, why: `${verdict.step}: ${verdict.why}` };
    }
    await fs.writeFile(
      path.join(dir, "DEPLOYED.json"),
      `${JSON.stringify({ sha, branch: cfg.branch, builtAt: new Date(now()).toISOString() }, null, 2)}\n`,
    );
    await switchLink(cfg, sha);
    const next = {
      ...state,
      skip: state.skip.filter((e) => e.sha !== sha),
      current: sha,
      previous: live,
      history: [
        ...state.history,
        { sha, from: live, at: new Date(now()).toISOString() },
      ].slice(-50),
    };
    await writeState(cfg, next);
    log(
      `DEPLOYED ${sha.slice(0, 7)} (was ${live ? live.slice(0, 7) : "nothing"}); the next run uses it`,
    );
    await prune(cfg, next, log);
    return { action: "deployed", sha };
  } finally {
    await dropLock(cfg);
  }
}

/** Go back to the build that was live before, and skip the one being left. */
export async function rollback(cfg, deps = {}) {
  const log = deps.log ?? (() => {});
  const live = await linkTarget(cfg);
  const state = await readState(cfg);
  const to = state.previous;
  if (to === null || to === live) {
    throw new UpdateError("there is no earlier build to go back to");
  }
  try {
    await fs.access(path.join(paths(cfg).releases, to));
  } catch {
    throw new UpdateError(`the earlier build ${to} is no longer on disk`);
  }
  await switchLink(cfg, to);
  await writeState(cfg, {
    ...state,
    current: to,
    previous: live,
    skip:
      live !== null && SHA.test(live)
        ? [
            ...state.skip.filter((e) => e.sha !== live),
            {
              sha: live,
              at: new Date((deps.now ?? Date.now)()).toISOString(),
              why: "rolled back",
              hold: true,
            },
          ].slice(-20)
        : state.skip,
  });
  log(
    `ROLLED BACK to ${to.slice(0, 7)} (left ${live ? live.slice(0, 7) : "nothing"}). ` +
      `${live ? live.slice(0, 7) : "It"} stays off until a new commit arrives or --retry.`,
  );
  return { from: live, to };
}

/** Forget the skipped commits, so the next check builds the branch tip again. */
export async function retry(cfg) {
  const state = await readState(cfg);
  await writeState(cfg, { ...state, skip: [] });
  return state.skip.map((e) => e.sha);
}

/** First install: keep the hand-copied folder as a release and put the link in its place. */
export async function adopt(cfg, deps = {}) {
  const log = deps.log ?? (() => {});
  const now = deps.now ?? Date.now;
  let st;
  try {
    st = await fs.lstat(cfg.link);
  } catch {
    throw new UpdateError(
      `${cfg.link} does not exist: nothing to adopt, just run a check`,
    );
  }
  if (st.isSymbolicLink()) {
    throw new UpdateError(`${cfg.link} is already a link`);
  }
  const name = `legacy-${new Date(now()).toISOString().slice(0, 10)}`;
  const { releases } = paths(cfg);
  await fs.mkdir(releases, { recursive: true });
  const dest = path.join(releases, name);
  await fs.rename(cfg.link, dest);
  await fs.symlink(dest, cfg.link);
  const state = await readState(cfg);
  await writeState(cfg, { ...state, current: name });
  log(`adopted ${cfg.link} as ${dest}; the link now points at it`);
  return name;
}

export async function status(cfg) {
  const state = await readState(cfg);
  let live;
  try {
    live = await linkTarget(cfg);
  } catch (err) {
    live = `(${err.message})`;
  }
  return {
    live,
    previous: state.previous,
    skip: state.skip,
    last: state.history.at(-1) ?? null,
  };
}

async function main(argv) {
  const stamp = () => new Date().toISOString();
  const log = (line) => console.log(`${stamp()} dcc-update: ${line}`);
  let cfg;
  try {
    cfg = loadConfig();
    const arg = argv[0];
    if (arg === "--status") {
      const s = await status(cfg);
      console.log(`live:     ${s.live ?? "nothing"}`);
      console.log(`previous: ${s.previous ?? "none"}`);
      console.log(
        `skipped:  ${s.skip.length ? s.skip.map((e) => `${e.sha} (${e.why}${e.hold ? ", held" : ""}, ${e.at})`).join("; ") : "none"}`,
      );
      if (s.last) console.log(`last deploy: ${s.last.sha} at ${s.last.at}`);
      return 0;
    }
    if (arg === "--rollback") {
      await rollback(cfg, { log });
      return 0;
    }
    if (arg === "--retry") {
      const dropped = await retry(cfg);
      log(`forgot ${dropped.length} skipped commit(s)`);
      return 0;
    }
    if (arg === "--adopt") {
      await adopt(cfg, { log });
      return 0;
    }
    if (arg !== undefined) {
      console.error(`update-dcc: unknown argument ${arg}`);
      return 64;
    }
    const r = await runUpdate(cfg, { log });
    // Quiet when there is nothing to say: this runs every few minutes.
    return r.action === "failed" ? 1 : 0;
  } catch (err) {
    if (err instanceof UpdateError) {
      log(err.message);
      return 2;
    }
    throw err;
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(err);
      process.exit(70);
    },
  );
}
