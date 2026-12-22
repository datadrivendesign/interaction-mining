import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { AGENT_RUN_LIST_LIMIT, agentRunColumn, isDeletable } from "./list.ts";

describe("the dashboard's agent run columns", () => {
  it("puts queued and running runs in Active", () => {
    assert.equal(agentRunColumn({ status: "QUEUED", outcome: null }), "active");
    assert.equal(
      agentRunColumn({ status: "RUNNING", outcome: null }),
      "active",
    );
  });

  it("keeps completed runs apart from failed and stopped ones", () => {
    assert.equal(
      agentRunColumn({ status: "COMPLETED", outcome: "success" }),
      "completed",
    );
    assert.equal(
      agentRunColumn({ status: "FAILED", outcome: "error" }),
      "failed",
    );
    assert.equal(
      agentRunColumn({ status: "FAILED", outcome: "stopped" }),
      "failed",
    );
  });

  it("loads a bounded number of runs", () => {
    assert.equal(AGENT_RUN_LIST_LIMIT, 50);
  });
});

describe("deleting a run", () => {
  it("allows queued runs and failed ones (stopped runs are FAILED too)", () => {
    assert.equal(isDeletable({ status: "QUEUED" }), true);
    assert.equal(isDeletable({ status: "FAILED" }), true);
  });

  it("refuses running runs (stop first) and keeps completed ones", () => {
    assert.equal(isDeletable({ status: "RUNNING" }), false);
    assert.equal(isDeletable({ status: "COMPLETED" }), false);
  });
});
