/**
 * Decides whether a capture may be deleted from the dashboard.
 *
 * A capture that has review records keeps them: reviews are the record of
 * what reviewers decided, and a capture cannot be deleted while they point at
 * it. A worker is refused. An admin is asked to confirm, and on confirmation
 * the reviews are deleted together with the capture.
 */
export type CaptureDeleteDecision =
  | { kind: "delete"; deleteReviews: boolean }
  | { kind: "confirm"; reviewCount: number }
  | { kind: "refuse"; message: string };

export const REVIEWED_DELETE_REFUSED =
  "This capture has been reviewed and cannot be deleted.";

export function captureDeleteDecision({
  isOwner,
  isAdmin,
  reviewCount,
  confirmedDeleteReviews,
}: {
  isOwner: boolean;
  isAdmin: boolean;
  reviewCount: number;
  confirmedDeleteReviews: boolean;
}): CaptureDeleteDecision {
  if (!isOwner) return { kind: "refuse", message: "User not authorized." };
  if (reviewCount <= 0) return { kind: "delete", deleteReviews: false };
  if (!isAdmin) return { kind: "refuse", message: REVIEWED_DELETE_REFUSED };
  if (!confirmedDeleteReviews) return { kind: "confirm", reviewCount };
  return { kind: "delete", deleteReviews: true };
}

/** Wording for the admin confirmation. */
export function reviewedDeleteWarning(reviewCount: number): string {
  const records =
    reviewCount === 1 ? "1 review record" : `${reviewCount} review records`;
  return `This capture has ${records}. Deleting the capture also deletes ${
    reviewCount === 1 ? "it" : "them"
  }. This cannot be undone.`;
}
