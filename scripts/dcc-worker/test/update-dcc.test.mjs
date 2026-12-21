import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  UpdateError,
  WORKER_FLAGS,
  adopt,
  loadConfig,
  missingFlags,
  readState,
  retry,
  rollback,
  runUpdate,
  status,
} from "../deploy/update-dcc.mjs";
import { buildRunArgs } from "../job-runner.mjs";

// A stand-in for the dcc repository: a real git repo whose "build" writes
// cli/dist/cli.js, a script that prints the flags listed in flags.txt as its
// --help. A commit can break the build or drop a flag.
const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.invalid",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
};
const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();

const BUILD_OK = `mkdir -p cli/dist
printf 'import fs from "node:fs";\\nconsole.log(fs.readFileSync(new URL("../../flags.txt", import.meta.url), "utf8"));\\n' > cli/dist/cli.js
`;

async function fixture(t) {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "dcc-update-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const origin = path.join(base, "origin");
  await fs.mkdir(origin);
  git(origin, "init", "--quiet", "--initial-branch", "main");
  const commit = async (files, message) => {
    for (const [name, text] of Object.entries(files)) {
      await fs.writeFile(path.join(origin, name), text);
    }
    git(origin, "add", "-A");
    git(origin, "commit", "--quiet", "-m", message);
    return git(origin, "rev-parse", "HEAD");
  };
  const flags = `Usage: dcc run ${WORKER_FLAGS.join(" <v> ")}\n`;
  const first = await commit(
    {
      "build.sh": BUILD_OK,
      "flags.txt": flags,
      "package.json": '{"type":"module"}\n',
      "note.txt": "one\n",
    },
    "first",
  );
  const cfg = loadConfig({
    HOME: base,
    DCC_UPDATE_REPO: origin,
    DCC_UPDATE_INSTALL: "true",
    DCC_UPDATE_BUILD: "sh build.sh",
    DCC_UPDATE_PNPM_SHIMS: "0",
  });
  const logs = [];
  const deps = { log: (l) => logs.push(l) };
  return { base, origin, commit, cfg, logs, deps, first, flags };
}

const liveNote = (cfg) => fs.readFile(path.join(cfg.link, "note.txt"), "utf8");

test("first check builds the branch tip and points the link at it", async (t) => {
  const f = await fixture(t);
  const r = await runUpdate(f.cfg, f.deps);
  assert.deepEqual(r, { action: "deployed", sha: f.first });
  assert.equal((await fs.lstat(f.cfg.link)).isSymbolicLink(), true);
  assert.equal(await liveNote(f.cfg), "one\n");
  // what the worker runs resolves through the link
  await fs.access(path.join(f.cfg.link, "cli", "dist", "cli.js"));
  const s = await status(f.cfg);
  assert.equal(s.live, f.first);
  assert.equal(s.previous, null);
});

test("nothing new: no build, nothing logged", async (t) => {
  const f = await fixture(t);
  await runUpdate(f.cfg, f.deps);
  f.logs.length = 0;
  assert.deepEqual(await runUpdate(f.cfg, f.deps), {
    action: "up-to-date",
    sha: f.first,
  });
  assert.deepEqual(f.logs, []);
});

test("a new commit goes live; the old build stays on disk for a run still using it", async (t) => {
  const f = await fixture(t);
  await runUpdate(f.cfg, f.deps);
  const oldDir = await fs.realpath(f.cfg.link);
  const second = await f.commit({ "note.txt": "two\n" }, "second");
  assert.deepEqual(await runUpdate(f.cfg, f.deps), {
    action: "deployed",
    sha: second,
  });
  assert.equal(await liveNote(f.cfg), "two\n");
  // a run that started before the switch holds the resolved folder, untouched
  assert.equal(
    await fs.readFile(path.join(oldDir, "note.txt"), "utf8"),
    "one\n",
  );
  const state = await readState(f.cfg);
  assert.equal(state.current, second);
  assert.equal(state.previous, f.first);
});

test("a commit that does not build is never switched to, and is not rebuilt every interval", async (t) => {
  const f = await fixture(t);
  await runUpdate(f.cfg, f.deps);
  const bad = await f.commit(
    {
      "build.sh": "echo 'error TS2339: nope' >&2\nexit 1\n",
      "note.txt": "bad\n",
    },
    "bad",
  );
  const r = await runUpdate(f.cfg, f.deps);
  assert.equal(r.action, "failed");
  assert.match(r.why, /^build: .*TS2339/);
  assert.equal(await liveNote(f.cfg), "one\n");
  assert.match(
    f.logs.at(-1),
    /NOT deployed: build failed\. The worker stays on/,
  );
  // the failed folder is gone and the commit is remembered
  await assert.rejects(fs.access(path.join(f.cfg.root, "releases", bad)));
  assert.deepEqual(await runUpdate(f.cfg, f.deps), {
    action: "skipped",
    sha: bad,
  });
  // ...but not forever: the machine may have been the cause (registry down)
  const hoursLater = () => Date.now() + f.cfg.retryAfterMs + 1000;
  assert.equal(
    (await runUpdate(f.cfg, { ...f.deps, now: hoursLater })).action,
    "failed",
  );
  // the fix arrives as a new commit and deploys
  const good = await f.commit(
    { "build.sh": BUILD_OK, "note.txt": "three\n" },
    "fix",
  );
  assert.deepEqual(await runUpdate(f.cfg, f.deps), {
    action: "deployed",
    sha: good,
  });
  assert.equal(await liveNote(f.cfg), "three\n");
});

test("a build without a flag the worker passes is refused", async (t) => {
  const f = await fixture(t);
  await runUpdate(f.cfg, f.deps);
  await f.commit(
    {
      "flags.txt": f.flags
        .replace("--auto-answer", "")
        .replace("--app <v>", ""),
      "note.txt": "old-main\n",
    },
    "no harness",
  );
  const r = await runUpdate(f.cfg, f.deps);
  assert.equal(r.action, "failed");
  assert.match(
    r.why,
    /^flags: this dcc does not have --app, --auto-answer, which the worker passes/,
  );
  assert.equal(await liveNote(f.cfg), "one\n");
});

test("the extra check command gates the switch", async (t) => {
  const f = await fixture(t);
  const cfg = { ...f.cfg, check: "test -f must-exist.txt" };
  assert.equal((await runUpdate(cfg, f.deps)).action, "failed");
  await assert.rejects(fs.lstat(cfg.link));
  await f.commit({ "must-exist.txt": "x\n" }, "add file");
  assert.equal((await runUpdate(cfg, f.deps)).action, "deployed");
});

test("rollback points back at the previous build and skips the one it left; retry forgets the skip", async (t) => {
  const f = await fixture(t);
  await runUpdate(f.cfg, f.deps);
  const second = await f.commit({ "note.txt": "two\n" }, "second");
  await runUpdate(f.cfg, f.deps);
  assert.deepEqual(await rollback(f.cfg, f.deps), {
    from: second,
    to: f.first,
  });
  assert.equal(await liveNote(f.cfg), "one\n");
  // the timer does not undo the rollback, however long it waits
  assert.deepEqual(await runUpdate(f.cfg, f.deps), {
    action: "skipped",
    sha: second,
  });
  const daysLater = () => Date.now() + 30 * 24 * 3_600_000;
  assert.deepEqual(await runUpdate(f.cfg, { ...f.deps, now: daysLater }), {
    action: "skipped",
    sha: second,
  });
  assert.equal(await liveNote(f.cfg), "one\n");
  assert.deepEqual(await retry(f.cfg), [second]);
  assert.deepEqual(await runUpdate(f.cfg, f.deps), {
    action: "deployed",
    sha: second,
  });
  assert.equal(await liveNote(f.cfg), "two\n");
});

test("rollback with nothing earlier says so", async (t) => {
  const f = await fixture(t);
  await runUpdate(f.cfg, f.deps);
  await assert.rejects(rollback(f.cfg, f.deps), /no earlier build/);
});

test("old builds are removed, but never the live one or the one before it", async (t) => {
  const f = await fixture(t);
  const cfg = { ...f.cfg, keep: 2 };
  await runUpdate(cfg, f.deps);
  const b = await f.commit({ "note.txt": "b\n" }, "b");
  await runUpdate(cfg, f.deps);
  const c = await f.commit({ "note.txt": "c\n" }, "c");
  await runUpdate(cfg, f.deps);
  const left = (await fs.readdir(path.join(cfg.root, "releases"))).sort();
  assert.deepEqual(left, [b, c].sort());
});

test("a hand-copied dcc folder is refused until adopted; adopt keeps it as the first release", async (t) => {
  const f = await fixture(t);
  await fs.mkdir(path.join(f.cfg.link, "cli", "dist"), { recursive: true });
  await fs.writeFile(path.join(f.cfg.link, "note.txt"), "hand copy\n");
  await assert.rejects(
    runUpdate(f.cfg, f.deps),
    (err) => err instanceof UpdateError && /--adopt/.test(err.message),
  );
  assert.equal(await liveNote(f.cfg), "hand copy\n");
  const name = await adopt(f.cfg, {
    ...f.deps,
    now: () => Date.parse("2026-12-19T12:00:00Z"),
  });
  assert.equal(name, "legacy-2026-12-19");
  assert.equal(await liveNote(f.cfg), "hand copy\n"); // same content, now through the link
  // the next check replaces it, and it is still there to roll back to
  assert.equal((await runUpdate(f.cfg, f.deps)).action, "deployed");
  assert.equal(await liveNote(f.cfg), "one\n");
  await rollback(f.cfg, f.deps);
  assert.equal(await liveNote(f.cfg), "hand copy\n");
});

test("a second updater does nothing while one is building; a stale lock is taken over", async (t) => {
  const f = await fixture(t);
  const lock = path.join(f.cfg.root, "lock");
  await fs.mkdir(lock, { recursive: true });
  assert.deepEqual(await runUpdate(f.cfg, f.deps), { action: "busy" });
  const later = () => Date.now() + 3 * f.cfg.stepTimeoutMs;
  assert.equal(
    (await runUpdate(f.cfg, { ...f.deps, now: later })).action,
    "deployed",
  );
  await assert.rejects(fs.access(lock));
});

test("an unreachable repository or a missing branch is an error, and nothing changes", async (t) => {
  const f = await fixture(t);
  await runUpdate(f.cfg, f.deps);
  await assert.rejects(
    runUpdate({ ...f.cfg, repo: path.join(f.base, "nowhere") }, f.deps),
    /cannot reach/,
  );
  await assert.rejects(
    runUpdate({ ...f.cfg, branch: "nope" }, f.deps),
    /has no branch nope/,
  );
  assert.equal(await liveNote(f.cfg), "one\n");
  // the lock was released both times
  assert.equal((await runUpdate(f.cfg, f.deps)).action, "up-to-date");
});

test("a failed download is not held against the commit: it is tried again at the next check", async (t) => {
  const f = await fixture(t);
  // ls-remote answers (the ref is copied in), but the objects cannot be fetched
  const broken = path.join(f.base, "broken");
  await fs.mkdir(path.join(broken, "refs", "heads"), { recursive: true });
  await fs.mkdir(path.join(broken, "objects"), { recursive: true });
  await fs.writeFile(path.join(broken, "HEAD"), "ref: refs/heads/main\n");
  await fs.writeFile(
    path.join(broken, "refs", "heads", "main"),
    `${f.first}\n`,
  );
  const r = await runUpdate({ ...f.cfg, repo: broken }, f.deps);
  assert.equal(r.action, "failed");
  assert.match(r.why, /^checkout:/);
  assert.match(f.logs.at(-1), /tried again at the next check/);
  assert.deepEqual((await readState(f.cfg)).skip, []);
  assert.deepEqual(await runUpdate(f.cfg, f.deps), {
    action: "deployed",
    sha: f.first,
  });
});

test("missingFlags matches whole flags only", () => {
  const help =
    "  --app <bundle id>   …\n  --app-name <n>\n  --auto-answer [n]\n";
  assert.deepEqual(
    missingFlags(help, ["--app", "--app-name", "--auto-answer"]),
    [],
  );
  assert.deepEqual(missingFlags("  --app-name <n>\n", ["--app"]), ["--app"]);
  assert.deepEqual(missingFlags("  --verify-done-later\n", ["--verify-done"]), [
    "--verify-done",
  ]);
});

test("the flag list covers every flag the worker builds a run with", () => {
  const sent = [
    ...buildRunArgs(
      { targetInput: "https://example.org", description: "g" },
      { dccCliPath: "cli.js" },
      "/t",
    ),
    ...buildRunArgs(
      { targetInput: "com.example.app", description: "g" },
      {
        dccCliPath: "cli.js",
        target: {
          kind: "ios",
          udid: "U",
          wdaUrl: "http://w",
          app: { bundleId: "com.example.app", name: "Example" },
        },
      },
      "/t",
    ),
  ].filter((a) => a.startsWith("--"));
  for (const flag of new Set(sent)) {
    assert.ok(
      WORKER_FLAGS.includes(flag),
      `${flag} is passed by the worker but not checked by the updater`,
    );
  }
});

test("loadConfig needs the repository and has the lab defaults", () => {
  assert.throws(() => loadConfig({ HOME: "/h" }), /DCC_UPDATE_REPO/);
  const cfg = loadConfig({
    HOME: "/h",
    DCC_UPDATE_REPO: "git@example.invalid:o/dcc.git",
  });
  assert.equal(cfg.branch, "main");
  assert.equal(cfg.link, "/h/dcc");
  assert.equal(cfg.root, "/h/dcc-releases");
  assert.equal(cfg.keep, 3);
  assert.deepEqual(cfg.requiredFlags, [...WORKER_FLAGS]);
});
