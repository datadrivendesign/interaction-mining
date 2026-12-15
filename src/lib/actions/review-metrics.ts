/**
 * Measurements a browser sends along with a review verdict. Kept free of
 * server-only imports so it can be unit tested.
 */

import { z } from "zod";

/** Reviewer-side measurements sent with a verdict. */
export const reviewMetricsSchema = z
  .object({
    // Capped at a day: a tab left open overnight is not a review duration.
    reviewDurationMs: z
      .number()
      .int()
      .nonnegative()
      .max(24 * 60 * 60 * 1000),
  })
  .strict();

export type ReviewMetrics = z.infer<typeof reviewMetricsSchema>;

/**
 * Metrics for the admin verdicts (approve, final deny), where they are a
 * nice-to-have: missing or malformed metrics give `undefined`, so the verdict
 * still goes through and its log row simply has no duration. An older open
 * tab that does not send them keeps working.
 */
export function optionalReviewMetrics(
  metrics: unknown,
): ReviewMetrics | undefined {
  const parsed = reviewMetricsSchema.safeParse(metrics);
  return parsed.success ? parsed.data : undefined;
}
