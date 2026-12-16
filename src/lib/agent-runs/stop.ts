/**
 * Stopping a run from the app. A stopped run is FAILED with outcome
 * "stopped": no new status, so no schema change. The worker notices because
 * every lease check wants status RUNNING; it stops dcc and reports nothing
 * more. Pure, so the viewer, the run list and the tests share it.
 */

export const STOPPED_OUTCOME = "stopped";

type RunStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";

/** Only a run that has not finished can be stopped. */
export function isStoppable(status: RunStatus): boolean {
  return status === "QUEUED" || status === "RUNNING";
}

export function isStopped(run: {
  status: RunStatus;
  outcome: string | null;
}): boolean {
  return run.status === "FAILED" && run.outcome === STOPPED_OUTCOME;
}

/** The run's error text: who stopped it, never their name or address. */
export function stopReason(byAdmin: boolean): string {
  return byAdmin
    ? "Stopped by an admin."
    : "Stopped by the person who started it.";
}
