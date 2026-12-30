import assert from "node:assert/strict";
import { test } from "node:test";

import {
  REVIEWED_DELETE_REFUSED,
  captureDeleteDecision,
  reviewedDeleteWarning,
} from "./capture-delete.ts";

const base = {
  isOwner: true,
  isAdmin: false,
  reviewCount: 0,
  confirmedDeleteReviews: false,
};

test("someone who does not own the capture is refused", () => {
  assert.deepEqual(
    captureDeleteDecision({ ...base, isOwner: false, isAdmin: true }),
    { kind: "refuse", message: "User not authorized." },
  );
});

test("a capture with no reviews is deleted, for a worker and an admin", () => {
  for (const isAdmin of [false, true]) {
    assert.deepEqual(captureDeleteDecision({ ...base, isAdmin }), {
      kind: "delete",
      deleteReviews: false,
    });
  }
});

test("a worker cannot delete a reviewed capture, even with the flag set", () => {
  for (const confirmedDeleteReviews of [false, true]) {
    assert.deepEqual(
      captureDeleteDecision({
        ...base,
        reviewCount: 2,
        confirmedDeleteReviews,
      }),
      { kind: "refuse", message: REVIEWED_DELETE_REFUSED },
    );
  }
});

test("an admin is asked to confirm before a reviewed capture is deleted", () => {
  assert.deepEqual(
    captureDeleteDecision({ ...base, isAdmin: true, reviewCount: 7 }),
    { kind: "confirm", reviewCount: 7 },
  );
});

test("an admin who confirmed deletes the capture and its reviews", () => {
  assert.deepEqual(
    captureDeleteDecision({
      ...base,
      isAdmin: true,
      reviewCount: 7,
      confirmedDeleteReviews: true,
    }),
    { kind: "delete", deleteReviews: true },
  );
});

test("the warning counts the review records", () => {
  assert.match(
    reviewedDeleteWarning(1),
    /has 1 review record\. .*deletes it\./,
  );
  assert.match(
    reviewedDeleteWarning(7),
    /has 7 review records\. .*deletes them\./,
  );
});
