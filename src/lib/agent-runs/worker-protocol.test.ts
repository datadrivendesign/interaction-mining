import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  LEASE_MS,
  MAX_ATTEMPTS,
  MAX_STEPS,
  MAX_STEP_TEXT,
  claimDecision,
  completeBodySchema,
  finalStatus,
  foreignProgressKey,
  foreignScreenshotKey,
  isStepScreenshotKey,
  leaseExpiry,
  liveSteps,
  progressBodySchema,
  progressKey,
  resultKey,
  stepScreenshotKey,
  uploadUrlsBodySchema,
  workerTokenMatches,
  type ClaimCandidate,
} from "./worker-protocol.ts";

const RUN = "64b7f0c2a1b2c3d4e5f60718";
const OTHER = "64b7f0c2a1b2c3d4e5f60719";
const LEASE = "0b6c3f0e-9a52-4d0a-8e47-0c9a1f6a2b3c";
const now = new Date("2026-12-15T12:00:00Z");

function run(over: Partial<ClaimCandidate> = {}): ClaimCandidate {
  return {
    status: "QUEUED",
    targetType: "URL",
    targetInput: "https://example.com",
    leaseExpiresAt: null,
    attempts: 0,
    ...over,
  };
}

describe("keys", () => {
  it("puts every object under agent-runs/<id>/", () => {
    assert.equal(stepScreenshotKey(RUN, 3), `agent-runs/${RUN}/steps/3.png`);
    assert.equal(resultKey(RUN), `agent-runs/${RUN}/result.json`);
  });

  it("accepts only this run's step keys", () => {
    assert.equal(isStepScreenshotKey(RUN, stepScreenshotKey(RUN, 0)), true);
    assert.equal(isStepScreenshotKey(RUN, stepScreenshotKey(RUN, 12)), true);
    assert.equal(isStepScreenshotKey(RUN, stepScreenshotKey(OTHER, 1)), false);
    assert.equal(
      isStepScreenshotKey(RUN, `agent-runs/${RUN}/result.json`),
      false,
    );
    assert.equal(
      isStepScreenshotKey(RUN, `agent-runs/${RUN}/steps/../x.png`),
      false,
    );
    assert.equal(
      isStepScreenshotKey(RUN, `agent-runs/${RUN}/steps/01.png`),
      false,
    );
    assert.equal(isStepScreenshotKey(RUN, `uploads/${RUN}/steps/1.png`), false);
  });
});

describe("claimDecision", () => {
  const ios = { ios: true };

  it("claims a queued website run", () => {
    assert.equal(claimDecision(run(), now, ios), "claim");
  });

  it("skips Android runs, which no worker runs yet", () => {
    assert.equal(
      claimDecision(run({ targetType: "PLAY_STORE_APP" }), now, ios),
      "skip",
    );
  });

  it("skips iOS runs for a worker without the phone", () => {
    const iosRun = run({ targetInput: "com.spotify.client" });
    assert.equal(claimDecision(iosRun, now, { ios: false }), "skip");
    assert.equal(claimDecision(iosRun, now, ios), "claim");
  });

  it("leaves a running run alone while its lease holds", () => {
    const held = run({
      status: "RUNNING",
      attempts: 1,
      leaseExpiresAt: new Date(now.getTime() + 1000),
    });
    assert.equal(claimDecision(held, now, ios), "skip");
  });

  it("reclaims an expired lease until the attempts run out", () => {
    const expired = run({
      status: "RUNNING",
      attempts: 1,
      leaseExpiresAt: new Date(now.getTime() - 1000),
    });
    assert.equal(claimDecision(expired, now, ios), "claim");
    assert.equal(
      claimDecision({ ...expired, attempts: MAX_ATTEMPTS }, now, ios),
      "fail",
    );
  });

  it("never touches a finished run", () => {
    assert.equal(claimDecision(run({ status: "COMPLETED" }), now, ios), "skip");
    assert.equal(claimDecision(run({ status: "FAILED" }), now, ios), "skip");
  });
});

describe("leaseExpiry", () => {
  it("is LEASE_MS after now", () => {
    assert.equal(leaseExpiry(now).getTime() - now.getTime(), LEASE_MS);
  });
});

describe("workerTokenMatches", () => {
  const token = "t".repeat(40);

  it("accepts the right bearer token", () => {
    assert.equal(workerTokenMatches(`Bearer ${token}`, token), true);
  });

  it("refuses a wrong, missing or malformed header", () => {
    assert.equal(workerTokenMatches(`Bearer ${token}x`, token), false);
    assert.equal(workerTokenMatches(null, token), false);
    assert.equal(workerTokenMatches(token, token), false);
  });

  it("refuses everything when the token is unset or short", () => {
    assert.equal(workerTokenMatches("Bearer ", undefined), false);
    assert.equal(workerTokenMatches("Bearer abc", "abc"), false);
  });
});

describe("request bodies", () => {
  it("bounds the number and size of screenshots", () => {
    const ok = { leaseId: LEASE, screenshots: [{ step: 0, bytes: 1000 }] };
    assert.equal(uploadUrlsBodySchema.safeParse(ok).success, true);
    const tooMany = {
      leaseId: LEASE,
      screenshots: Array.from({ length: MAX_STEPS + 1 }, (_, step) => ({
        step,
        bytes: 1,
      })),
    };
    assert.equal(uploadUrlsBodySchema.safeParse(tooMany).success, false);
    const tooBig = {
      leaseId: LEASE,
      screenshots: [{ step: 0, bytes: 11 * 1024 * 1024 }],
    };
    assert.equal(uploadUrlsBodySchema.safeParse(tooBig).success, false);
    assert.equal(
      uploadUrlsBodySchema.safeParse({ ...ok, leaseId: "nope" }).success,
      false,
    );
  });

  it("refuses unknown top-level fields and outcomes", () => {
    assert.equal(
      completeBodySchema.safeParse({ leaseId: LEASE, outcome: "success" })
        .success,
      true,
    );
    assert.equal(
      completeBodySchema.safeParse({ leaseId: LEASE, outcome: "won" }).success,
      false,
    );
    assert.equal(
      completeBodySchema.safeParse({
        leaseId: LEASE,
        outcome: "success",
        status: "COMPLETED",
      }).success,
      false,
    );
  });

  it("finds a screenshot key that belongs to another run", () => {
    const body = completeBodySchema.parse({
      leaseId: LEASE,
      outcome: "success",
      result: {
        status: "success",
        steps: [
          { step: 0, screenshotKey: stepScreenshotKey(RUN, 0) },
          { step: 1, screenshotKey: stepScreenshotKey(OTHER, 1) },
        ],
      },
    });
    assert.equal(foreignScreenshotKey(RUN, body), stepScreenshotKey(OTHER, 1));
    assert.equal(
      foreignScreenshotKey(OTHER, { ...body, result: undefined }),
      null,
    );
  });
});

describe("finalStatus", () => {
  it("fails only a worker error; every dcc verdict completes", () => {
    assert.equal(finalStatus("success"), "COMPLETED");
    assert.equal(finalStatus("infeasible"), "COMPLETED");
    assert.equal(finalStatus("needs_help"), "COMPLETED");
    assert.equal(finalStatus("error"), "FAILED");
  });
});

describe("progress", () => {
  const step = (n: number) => ({
    step: n,
    reason: "open the menu",
    action: { type: "click", target: { index: 3 } },
    latencyMs: 812,
    capturedAt: "2026-12-15T12:00:01.000Z",
  });

  it("keeps progress.json beside the run's other objects", () => {
    assert.equal(progressKey(RUN), `agent-runs/${RUN}/progress.json`);
  });

  it("accepts the step records a running run has so far", () => {
    const body = { leaseId: LEASE, steps: [step(0), step(1)] };
    assert.equal(progressBodySchema.safeParse(body).success, true);
    assert.equal(
      progressBodySchema.safeParse({ leaseId: LEASE, steps: [] }).success,
      true,
    );
  });

  it("accepts a step's own screenshot key and no other", () => {
    const withKey = (n: number, key: string) => ({
      leaseId: LEASE,
      steps: [step(0), { ...step(n), screenshotKey: key }],
    });
    const own = withKey(1, stepScreenshotKey(RUN, 1));
    assert.equal(progressBodySchema.safeParse(own).success, true);
    assert.equal(foreignProgressKey(RUN, own), null);
    // Another step's key, another run's key, anything else.
    for (const key of [
      stepScreenshotKey(RUN, 0),
      stepScreenshotKey(OTHER, 1),
      `agent-runs/${RUN}/result.json`,
      "x",
    ]) {
      assert.equal(foreignProgressKey(RUN, withKey(1, key)), key);
    }
  });

  it("refuses unknown fields, bad leases and oversize text", () => {
    const refused = [
      { leaseId: LEASE, steps: [{ ...step(0), extra: true }] },
      { leaseId: LEASE, steps: [step(0)], extra: true },
      { leaseId: "not-a-uuid", steps: [step(0)] },
      { leaseId: LEASE, steps: [{ ...step(0), action: {} }] },
      { leaseId: LEASE, steps: [{ ...step(0), step: -1 }] },
      {
        leaseId: LEASE,
        steps: [{ ...step(0), reason: "x".repeat(MAX_STEP_TEXT + 1) }],
      },
      {
        leaseId: LEASE,
        steps: Array.from({ length: MAX_STEPS + 1 }, (_, i) => step(i)),
      },
    ];
    for (const body of refused) {
      assert.equal(
        progressBodySchema.safeParse(body).success,
        false,
        JSON.stringify(body).slice(0, 120),
      );
    }
  });

  it("shows only the current attempt's steps, in step order", () => {
    const stored = { leaseId: LEASE, steps: [step(1), step(0)] };
    assert.deepEqual(
      liveSteps(stored, LEASE).map((s) => s.step),
      [0, 1],
    );
    // Written by an attempt that has since been replaced.
    assert.deepEqual(liveSteps(stored, "another-lease"), []);
    // No lease (the run is not running) or nothing usable stored.
    assert.deepEqual(liveSteps(stored, null), []);
    assert.deepEqual(liveSteps(null, LEASE), []);
    assert.deepEqual(liveSteps({ leaseId: LEASE, steps: "x" }, LEASE), []);
  });
});
