// lib/crawl-target.ts
//
// What a Capture Trace target is, read off the raw input. Mirrors
// scripts/dcc-worker/target.mjs: the database stores every non-Play-Store
// request as a URL-type row, so this is how the form, the create action and
// the viewer tell a website from an iOS app without a schema change.

export const CrawlTargetKind = {
  WEBSITE: "website",
  ANDROID: "android",
  IOS: "ios",
} as const;
export type CrawlTargetKind =
  (typeof CrawlTargetKind)[keyof typeof CrawlTargetKind];

// iOS bundle ids are reverse-DNS names: letters, digits and hyphens per
// label, at least two labels (e.g. com.spotify.client).
const BUNDLE_ID_RE = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const APP_STORE_HOSTS = new Set(["apps.apple.com", "itunes.apple.com"]);

function parseUrl(input: string): URL | null {
  try {
    return new URL(input);
  } catch {
    return null;
  }
}

/** True for a bare iOS bundle id such as com.spotify.client. */
export function isIosBundleId(input: string): boolean {
  const trimmed = input.trim();
  return parseUrl(trimmed) === null && BUNDLE_ID_RE.test(trimmed);
}

/** The numeric track id from an App Store link, or null for anything else. */
export function parseAppStoreTrackId(input: string): string | null {
  const url = parseUrl(input.trim());
  if (url === null || !APP_STORE_HOSTS.has(url.hostname.toLowerCase())) {
    return null;
  }
  return url.pathname.match(/\/id(\d+)(?:\/|$)/)?.[1] ?? null;
}

/** True for an http(s) URL. */
export function isWebsiteUrl(input: string): boolean {
  const url = parseUrl(input.trim());
  return (
    url !== null && (url.protocol === "http:" || url.protocol === "https:")
  );
}

/** True when the input names an iOS app: a bundle id or an App Store link. */
export function isIosTarget(input: string): boolean {
  return parseAppStoreTrackId(input) !== null || isIosBundleId(input);
}

/**
 * How a URL-type crawl request reads to a person: its kind and, when the
 * input is itself a link, an href to open.
 */
export function describeUrlTarget(targetInput: string): {
  label: "Website" | "iOS app";
  href: string | null;
} {
  const trimmed = targetInput.trim();
  if (isIosTarget(trimmed)) {
    return {
      label: "iOS app",
      href: parseAppStoreTrackId(trimmed) !== null ? trimmed : null,
    };
  }
  return { label: "Website", href: isWebsiteUrl(trimmed) ? trimmed : null };
}
