/**
 * How the dashboard groups and limits a person's agent runs. Pure, so the
 * dashboard, the delete action and the tests share one rule.
 */

type RunStatus = "QUEUED" | "RUNNING" | "COMPLETED" | "FAILED";

/** The dashboard loads this many of a person's newest runs. */
export const AGENT_RUN_LIST_LIMIT = 50;

export type AgentRunColumn = "active" | "completed" | "failed";

/** Which dashboard column a run sits in; stopped runs go with the failed. */
export function agentRunColumn(run: {
  status: RunStatus;
  outcome: string | null;
}): AgentRunColumn {
  if (run.status === "QUEUED" || run.status === "RUNNING") return "active";
  if (run.status === "COMPLETED") return "completed";
  return "failed";
}

/**
 * Statuses a run may be deleted in. A queued run has not started; a failed
 * or stopped one (stopped is FAILED underneath) is over. A running run must
 * be stopped first (the worker holds a lease and is still uploading), and a
 * completed run is kept: it is the data agent runs exist to collect. The
 * delete action also uses this list as its write-time guard.
 */
export const DELETABLE_STATUSES = ["QUEUED", "FAILED"] as const;

export function isDeletable(run: { status: RunStatus }): boolean {
  return (DELETABLE_STATUSES as readonly RunStatus[]).includes(run.status);
}
