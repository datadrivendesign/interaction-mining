import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  classifyWdaLog,
  diagnoseWdaDown,
  expiryNotice,
  findWdaProfile,
  parseProfileExpiry,
  readLogTail,
  readProfileExpiry,
} from "../wda-health.mjs";

const WDA_URL = "http://127.0.0.1:8100";
const NOW = new Date("2026-12-20T12:00:00Z");
const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>CreationDate</key>
  <date>2026-12-14T09:00:00Z</date>
  <key>ExpirationDate</key>
  <date>2026-12-21T09:00:00Z</date>
</dict></plist>`;

test("parseProfileExpiry reads ExpirationDate and nothing else", () => {
  assert.equal(
    parseProfileExpiry(PLIST)?.toISOString(),
    "2026-12-21T09:00:00.000Z",
  );
  assert.equal(parseProfileExpiry("<plist></plist>"), null);
  assert.equal(
    parseProfileExpiry("<key>ExpirationDate</key><date>not a date</date>"),
    null,
  );
});

test("readProfileExpiry decodes with security cms and gives null on failure", async () => {
  const calls = [];
  const ok = (cmd, args, _opts, cb) => {
    calls.push([cmd, ...args]);
    cb(null, PLIST);
  };
  assert.equal(
    (
      await readProfileExpiry("/p.mobileprovision", { execFileFn: ok })
    )?.toISOString(),
    "2026-12-21T09:00:00.000Z",
  );
  assert.deepEqual(calls[0], [
    "security",
    "cms",
    "-D",
    "-i",
    "/p.mobileprovision",
  ]);

  const failing = (_c, _a, _o, cb) => cb(new Error("unable to decode"), "");
  assert.equal(await readProfileExpiry("/p", { execFileFn: failing }), null);
  const throwing = () => {
    throw new Error("spawn failed");
  };
  assert.equal(await readProfileExpiry("/p", { execFileFn: throwing }), null);
});

test("findWdaProfile picks the newest WDA device build and ignores other projects", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "wda-home-"));
  try {
    const derived = path.join(home, "Library/Developer/Xcode/DerivedData");
    const app = "Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app";
    for (const dir of ["WebDriverAgent-old", "WebDriverAgent-new", "Other-x"]) {
      await mkdir(path.join(derived, dir, app), { recursive: true });
      await writeFile(
        path.join(derived, dir, app, "embedded.mobileprovision"),
        "x",
      );
    }
    const newer = new Date(Date.now() + 60_000);
    const { utimes } = await import("node:fs/promises");
    await utimes(
      path.join(derived, "WebDriverAgent-new", app, "embedded.mobileprovision"),
      newer,
      newer,
    );
    assert.equal(
      await findWdaProfile(home),
      path.join(derived, "WebDriverAgent-new", app, "embedded.mobileprovision"),
    );
    assert.equal(await findWdaProfile(path.join(home, "nobody")), null);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

test("classifyWdaLog names the latest problem since WDA last started", () => {
  assert.match(
    classifyWdaLog(
      "Testing started\nThe application could not be launched because its profile has not been explicitly trusted by the user.\n",
    ),
    /does not trust WebDriverAgent's developer certificate.*VPN & Device Management/,
  );
  assert.match(
    classifyWdaLog("error: Provisioning profile has expired.\n"),
    /signature has expired.*re-sign/,
  );
  assert.match(
    classifyWdaLog("Developer Mode is disabled on this device\n"),
    /Developer Mode is off/,
  );
  // A problem followed by a successful start is history, not the cause.
  assert.equal(
    classifyWdaLog(
      "profile has expired\nServerURLHere->http://10.0.0.2:8100<-ServerURLHere\n",
    ),
    null,
  );
  assert.equal(classifyWdaLog("** TEST EXECUTE FAILED **\n"), null);
  assert.equal(classifyWdaLog(null), null);
});

test("readLogTail returns the end of a file, or null when unreadable", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "wda-log-"));
  try {
    const file = path.join(dir, "wda.log");
    await writeFile(file, `${"x".repeat(100_000)}\nlast line\n`);
    const tail = await readLogTail(file);
    assert.ok(tail.endsWith("last line\n"));
    assert.ok(tail.length <= 64 * 1024);
    assert.equal(await readLogTail(path.join(dir, "missing.log")), null);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("diagnoseWdaDown: an expired profile wins, then the log, then the plain message", async () => {
  const expired = async () => new Date("2026-12-19T09:00:00Z");
  const valid = async () => new Date("2026-12-21T09:00:00Z");
  const untrusted = async () => "profile has not been explicitly trusted\n";

  assert.match(
    await diagnoseWdaDown({
      wdaUrl: WDA_URL,
      profilePath: "/p",
      logPath: "/l",
      now: NOW,
      readExpiry: expired,
      readLog: untrusted,
    }),
    /signature expired on 2026-12-19\. A lab admin needs to re-sign it/,
  );
  assert.match(
    await diagnoseWdaDown({
      wdaUrl: WDA_URL,
      profilePath: "/p",
      logPath: "/l",
      now: NOW,
      readExpiry: valid,
      readLog: untrusted,
    }),
    /^WebDriverAgent is not running on the lab iPhone: the lab iPhone does not trust/,
  );
  const plain = /WebDriverAgent is not reachable at http:\/\/127\.0\.0\.1:8100/;
  assert.match(
    await diagnoseWdaDown({
      wdaUrl: WDA_URL,
      profilePath: "/p",
      logPath: "/l",
      now: NOW,
      readExpiry: async () => null,
      readLog: async () => null,
    }),
    plain,
  );
  // Without the settings nothing is read at all.
  const never = async () => {
    throw new Error("should not be read");
  };
  assert.match(
    await diagnoseWdaDown({
      wdaUrl: WDA_URL,
      now: NOW,
      readExpiry: never,
      readLog: never,
    }),
    plain,
  );
});

test("expiryNotice warns within two days and after expiry, and is quiet otherwise", () => {
  assert.equal(expiryNotice(null, NOW), null);
  assert.equal(expiryNotice(new Date("2026-12-25T00:00:00Z"), NOW), null);
  assert.match(
    expiryNotice(new Date("2026-12-21T09:00:00Z"), NOW),
    /expires on 2026-12-21; re-sign it before then/,
  );
  assert.match(
    expiryNotice(new Date("2026-12-19T09:00:00Z"), NOW),
    /expired on 2026-12-19; iOS runs will fail/,
  );
});
