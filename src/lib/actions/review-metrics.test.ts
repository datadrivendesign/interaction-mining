import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  optionalReviewMetrics,
  reviewMetricsSchema,
} from "./review-metrics.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

describe("reviewMetricsSchema", () => {
  it("accepts a duration from zero up to a day", () => {
    assert.equal(
      reviewMetricsSchema.safeParse({ reviewDurationMs: 0 }).success,
      true,
    );
    assert.equal(
      reviewMetricsSchema.safeParse({ reviewDurationMs: DAY_MS }).success,
      true,
    );
  });

  it("rejects negative, fractional, oversized, and extra fields", () => {
    for (const bad of [
      { reviewDurationMs: -1 },
      { reviewDurationMs: 1.5 },
      { reviewDurationMs: DAY_MS + 1 },
      { reviewDurationMs: "90000" },
      { reviewDurationMs: 1000, extra: true },
      {},
    ]) {
      assert.equal(reviewMetricsSchema.safeParse(bad).success, false);
    }
  });
});

describe("optionalReviewMetrics", () => {
  it("returns valid metrics unchanged", () => {
    assert.deepEqual(optionalReviewMetrics({ reviewDurationMs: 90_000 }), {
      reviewDurationMs: 90_000,
    });
  });

  it("returns undefined when nothing was sent, as an older tab does", () => {
    assert.equal(optionalReviewMetrics(undefined), undefined);
    assert.equal(optionalReviewMetrics(null), undefined);
  });

  it("returns undefined for malformed metrics instead of failing", () => {
    for (const bad of [
      { reviewDurationMs: -5 },
      { reviewDurationMs: DAY_MS * 2 },
      { reviewDurationMs: "soon" },
      { reviewDurationMs: 1000, injected: "x" },
      "90000",
      42,
      [],
    ]) {
      assert.equal(optionalReviewMetrics(bad), undefined);
    }
  });
});
