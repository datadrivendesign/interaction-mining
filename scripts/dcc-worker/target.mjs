/**
 * What an agent run target is, decided from the raw input alone.
 *
 * The app stores every non-Play-Store request as a URL-type row, so the
 * worker is the only place that tells a website from an iOS app. Three
 * shapes are accepted:
 *   - an http(s) URL that is not a store listing          -> web
 *   - an App Store link (apps.apple.com/.../id<number>)   -> ios (by track id)
 *   - a bare bundle id (reverse-DNS, e.g. com.spotify.client) -> ios (by bundle id)
 * Anything else — Play Store links, private hosts, other schemes — is not
 * dispatchable and classifies as null.
 */

/**
 * Rejects literal loopback/private IPs and well-known internal hostnames.
 *
 * NOTE: this is a literal string check only — it does not resolve DNS, so a
 * hostname that *resolves* to a private address at request time (DNS
 * rebinding) is not caught here. Closing that gap would require a
 * resolve-then-check approach; out of scope for now.
 *
 * @param {string} hostname
 * @returns {boolean}
 */
export function isPrivateOrLoopbackHost(hostname) {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") {
    return true;
  }
  return (
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2[0-9]|3[0-1])\./.test(host) ||
    /^169\.254\./.test(host)
  );
}

// iOS bundle ids are reverse-DNS names: letters, digits and hyphens in each
// label, at least two labels. (Android package names have the same shape
// minus hyphens; the app's form keeps those on the Play Store path, so a
// bare id reaching the worker is an iOS one.)
const BUNDLE_ID_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const APP_STORE_HOSTS = new Set(["apps.apple.com", "itunes.apple.com"]);

/**
 * @typedef {{kind: "web", input: string, url: string}} WebTarget
 * @typedef {{kind: "ios", input: string, bundleId?: string, trackId?: number}} IosTarget
 */

/**
 * Why this worker will not run a target, or null when it will. The app
 * already refuses most bad input; this is the last check before a browser or
 * the phone acts on it, so private hosts never reach the agent.
 * @param {unknown} targetInput
 * @param {boolean} iosEnabled
 * @returns {string | null}
 */
export function targetProblem(targetInput, iosEnabled) {
  const target = classifyTarget(targetInput);
  if (target === null) {
    return "This target cannot be run: use a public website (http or https), an iOS bundle id or an App Store link.";
  }
  if (target.kind === "ios" && !iosEnabled) {
    return "iOS targets are not enabled on this worker.";
  }
  return null;
}

/**
 * @param {unknown} targetInput
 * @returns {WebTarget | IosTarget | null}
 */
export function classifyTarget(targetInput) {
  if (typeof targetInput !== "string") return null;
  const input = targetInput.trim();
  if (input === "") return null;

  let url = null;
  try {
    url = new URL(input);
  } catch {
    url = null;
  }
  if (url === null) {
    return BUNDLE_ID_RE.test(input)
      ? { kind: "ios", input, bundleId: input }
      : null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;

  const host = url.hostname.toLowerCase();
  if (APP_STORE_HOSTS.has(host)) {
    const match = url.pathname.match(/\/id(\d+)(?:\/|$)/);
    return match ? { kind: "ios", input, trackId: Number(match[1]) } : null;
  }
  if (host === "play.google.com") return null;
  if (isPrivateOrLoopbackHost(host)) return null;
  return { kind: "web", input, url: input };
}
