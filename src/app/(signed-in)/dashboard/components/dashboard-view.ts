/**
 * Which set of dashboard columns is showing. Plain module (no "use client"),
 * so the server page and the tabs both call it.
 */
export type DashboardView = "captures" | "agent-runs";

/** `?view=` value to tab; anything unknown falls back to Captures. */
export function parseDashboardView(
  value: string | string[] | undefined,
): DashboardView {
  return value === "agent-runs" ? "agent-runs" : "captures";
}
