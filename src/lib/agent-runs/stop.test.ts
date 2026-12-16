import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { isStoppable, isStopped, stopReason } from "./stop.ts";

describe("stopping a run", () => {
  it("can stop only a queued or running run", () => {
    assert.equal(isStoppable("QUEUED"), true);
    assert.equal(isStoppable("RUNNING"), true);
    assert.equal(isStoppable("COMPLETED"), false);
    assert.equal(isStoppable("FAILED"), false);
  });

  it("tells a stopped run from a failed one", () => {
    assert.equal(isStopped({ status: "FAILED", outcome: "stopped" }), true);
    assert.equal(isStopped({ status: "FAILED", outcome: "error" }), false);
    assert.equal(isStopped({ status: "FAILED", outcome: null }), false);
    // A worker's own verdict on a completed run never reads as stopped.
    assert.equal(isStopped({ status: "COMPLETED", outcome: "stopped" }), false);
  });

  it("says who stopped it without naming anyone", () => {
    assert.match(stopReason(false), /person who started it/);
    assert.match(stopReason(true), /admin/);
  });
});
