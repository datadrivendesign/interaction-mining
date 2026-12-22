/**
 * Searching apps from the agent run form. The lab database holds a
 * copy of app platform's app list (synced once from prod, December 2026);
 * picking a result only fills in the target field, which stays editable.
 * Pure, so the action, the form and the tests share it.
 */

import { z } from "zod";

import { isIosBundleId } from "../agent-run-target.ts";

export const APP_SEARCH_LIMIT = 10;
export const APP_SEARCH_MIN_LENGTH = 2;

export const appSearchInputSchema = z.object({
  query: z.string().trim().min(APP_SEARCH_MIN_LENGTH).max(100),
  os: z.enum(["ios", "android"]),
});
export type AppSearchInput = z.infer<typeof appSearchInputSchema>;

/** What the form shows for one result; nothing else leaves the server. */
export interface AppSearchResult {
  id: string;
  name: string;
  company: string;
  icon: string;
  packageName: string;
  os: "ios" | "android";
}

/**
 * Escapes regex characters. Prisma's MongoDB `contains` sends its string to
 * MongoDB as a regex unescaped: "(" fails the query and "." matches anything.
 */
export function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Orders matches so names that start with the query come first, then names
 * that contain it, then bundle id matches; ties by name.
 */
export function rankAppMatches<T extends { name: string; packageName: string }>(
  apps: T[],
  query: string,
): T[] {
  const q = query.trim().toLowerCase();
  const score = (a: T) => {
    const name = a.name.toLowerCase();
    if (name.startsWith(q)) return 0;
    if (name.includes(q)) return 1;
    return 2;
  };
  return [...apps].sort(
    (a, b) => score(a) - score(b) || a.name.localeCompare(b.name),
  );
}

/**
 * The value a picked app puts in the target field. An iOS app whose package
 * name is a bundle id gives that; one stored under its numeric App Store id
 * gives the App Store link, which the worker resolves by track id. Android
 * apps give their package name.
 */
export function appTargetValue(app: {
  packageName: string;
  os: string;
}): string {
  const name = app.packageName.trim();
  if (app.os === "ios" && !isIosBundleId(name) && /^\d+$/.test(name)) {
    return `https://apps.apple.com/app/id${name}`;
  }
  return name;
}
