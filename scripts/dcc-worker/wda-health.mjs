import { execFile } from "node:child_process";
import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";

/**
 * Why WebDriverAgent is down, in words a labmate can act on.
 *
 * From the worker, a WDA that was never started, one whose free-account
 * signature expired (every 7 days) and one the phone no longer trusts look
 * the same: /status does not answer. Two things can tell them apart:
 *   - the provisioning profile inside the WDA app Xcode built, which carries
 *     the signature's expiry date (reliable);
 *   - the output of `dcc wda` (xcodebuild), when it is written to a log file
 *     the worker can read. The patterns below are best guesses at Apple's
 *     wording and have not all been seen on the lab machine yet; anything they
 *     miss falls back to the plain "not reachable" message.
 */

// Days before expiry that the worker starts warning in its log.
export const EXPIRY_WARN_DAYS = 2;
// Bytes read from the end of the `dcc wda` log.
const LOG_TAIL_BYTES = 64 * 1024;
// WDA prints this once it is serving; problems logged before it are old.
const WDA_STARTED_MARKER = "ServerURLHere";

const RESTART = "then restart it on the lab machine (dcc wda)";

const LOG_PROBLEMS = [
  {
    pattern:
      /not (been )?(explicitly )?trusted|untrusted developer|invalid code signature/i,
    reason: `the lab iPhone does not trust WebDriverAgent's developer certificate. A lab admin needs to trust it on the phone (Settings > General > VPN & Device Management), ${RESTART}`,
  },
  {
    pattern: /profile has expired|expired (provisioning )?profile/i,
    reason: `WebDriverAgent's signature has expired. A lab admin needs to re-sign it in Xcode, ${RESTART}`,
  },
  {
    pattern: /developer mode (is )?(disabled|not enabled|off)/i,
    reason: `Developer Mode is off on the lab iPhone. A lab admin needs to turn it on (Settings > Privacy & Security), ${RESTART}`,
  },
  {
    pattern: /device (is|was) locked/i,
    reason: `the lab iPhone was locked when WebDriverAgent started. A lab admin needs to unlock it, ${RESTART}`,
  },
];

/**
 * The ExpirationDate of a decoded provisioning profile (plist XML).
 * @param {string} plistXml
 * @returns {Date | null}
 */
export function parseProfileExpiry(plistXml) {
  const m = /<key>ExpirationDate<\/key>\s*<date>([^<]+)<\/date>/.exec(
    String(plistXml ?? ""),
  );
  if (!m) return null;
  const date = new Date(m[1].trim());
  return Number.isNaN(date.getTime()) ? null : date;
}

/**
 * Decodes a .mobileprovision with `security cms -D` and reads its expiry.
 * Never throws: an unreadable or malformed profile gives null.
 * @param {string} profilePath
 * @param {{execFileFn?: typeof execFile}} [opts]
 * @returns {Promise<Date | null>}
 */
export function readProfileExpiry(profilePath, opts = {}) {
  const execFileFn = opts.execFileFn ?? execFile;
  return new Promise((resolve) => {
    try {
      execFileFn(
        "security",
        ["cms", "-D", "-i", profilePath],
        { timeout: 10_000, maxBuffer: 1024 * 1024 },
        (err, stdout) => resolve(err ? null : parseProfileExpiry(stdout)),
      );
    } catch {
      resolve(null);
    }
  });
}

/**
 * The newest WDA profile Xcode built under `home`, or null. Used when
 * DCC_WDA_PROFILE is unset; it only finds builds made by the same account.
 * @param {string} home
 * @param {{readdir?: typeof readdir, stat?: typeof stat}} [fs]
 * @returns {Promise<string | null>}
 */
export async function findWdaProfile(home, fs = {}) {
  const readdirFn = fs.readdir ?? readdir;
  const statFn = fs.stat ?? stat;
  const derived = path.join(home, "Library/Developer/Xcode/DerivedData");
  let dirs;
  try {
    dirs = await readdirFn(derived);
  } catch {
    return null;
  }
  let best = null;
  for (const dir of dirs) {
    if (!String(dir).startsWith("WebDriverAgent-")) continue;
    const candidate = path.join(
      derived,
      String(dir),
      "Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app/embedded.mobileprovision",
    );
    try {
      const s = await statFn(candidate);
      if (best === null || s.mtimeMs > best.mtimeMs)
        best = { path: candidate, mtimeMs: s.mtimeMs };
    } catch {
      // no device build in this folder
    }
  }
  return best?.path ?? null;
}

/**
 * The last problem in a `dcc wda` log since WDA last started serving.
 * @param {string} text
 * @returns {string | null}
 */
export function classifyWdaLog(text) {
  let found = null;
  for (const line of String(text ?? "").split("\n")) {
    if (line.includes(WDA_STARTED_MARKER)) {
      found = null;
      continue;
    }
    const hit = LOG_PROBLEMS.find((p) => p.pattern.test(line));
    if (hit) found = hit.reason;
  }
  return found;
}

/**
 * The end of a log file, or null when it cannot be read.
 * @param {string} logPath
 * @param {{openFn?: typeof open}} [opts]
 * @returns {Promise<string | null>}
 */
export async function readLogTail(logPath, opts = {}) {
  let handle;
  try {
    handle = await (opts.openFn ?? open)(logPath, "r");
    const { size } = await handle.stat();
    const length = Math.min(size, LOG_TAIL_BYTES);
    const buf = Buffer.alloc(length);
    await handle.read(buf, 0, length, size - length);
    return buf.toString("utf8");
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

const day = (date) => date.toISOString().slice(0, 10);

/**
 * The error a run gets when WDA's /status does not answer.
 * @param {{
 *   wdaUrl: string,
 *   profilePath?: string | null,
 *   logPath?: string | null,
 *   now?: Date,
 *   readExpiry?: (p: string) => Promise<Date | null>,
 *   readLog?: (p: string) => Promise<string | null>,
 * }} opts
 * @returns {Promise<string>}
 */
export async function diagnoseWdaDown(opts) {
  const now = opts.now ?? new Date();
  const readExpiry = opts.readExpiry ?? ((p) => readProfileExpiry(p));
  const readLog = opts.readLog ?? ((p) => readLogTail(p));

  const expiry = opts.profilePath ? await readExpiry(opts.profilePath) : null;
  if (expiry !== null && expiry.getTime() <= now.getTime()) {
    return `WebDriverAgent is not running on the lab iPhone: its signature expired on ${day(expiry)}. A lab admin needs to re-sign it in Xcode, ${RESTART}`;
  }
  const fromLog = opts.logPath
    ? classifyWdaLog(await readLog(opts.logPath))
    : null;
  if (fromLog !== null)
    return `WebDriverAgent is not running on the lab iPhone: ${fromLog}`;
  return `WebDriverAgent is not reachable at ${opts.wdaUrl}; it must be started on the lab machine (dcc wda) before iOS requests can run`;
}

/**
 * A log line for the admin when the signature expires soon or has expired.
 * @param {Date | null} expiry
 * @param {Date} [now]
 * @param {number} [warnDays]
 * @returns {string | null}
 */
export function expiryNotice(
  expiry,
  now = new Date(),
  warnDays = EXPIRY_WARN_DAYS,
) {
  if (expiry === null) return null;
  const msLeft = expiry.getTime() - now.getTime();
  if (msLeft <= 0)
    return `WebDriverAgent's signature expired on ${day(expiry)}; iOS runs will fail until it is re-signed`;
  if (msLeft <= warnDays * 24 * 60 * 60 * 1000)
    return `WebDriverAgent's signature expires on ${day(expiry)}; re-sign it before then`;
  return null;
}
