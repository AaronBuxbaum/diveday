import { describe, expect, it } from "vitest";
import {
  REVIEW_NOT_STARTED,
  type ReviewAttempt,
  type ReviewAttemptEvent,
  reviewAttemptReducer,
} from "./review-attempt";
import { richPayload } from "./view-fixtures.test-support";

it("starts with nothing read, chosen, sending, failed or being discarded", () => {
  expect(REVIEW_NOT_STARTED).toEqual({
    current: null,
    original: null,
    status: null,
    busy: false,
    failed: false,
    discarding: false,
  });
});

const current = richPayload("trip-1");
const OPEN: ReviewAttempt = {
  current,
  original: { name: "Priya Shah", sameAssignment: true },
  status: "boarded",
  busy: true,
  failed: true,
  discarding: false,
};
const SENDING = { ...OPEN, failed: false };

describe("reviewAttemptReducer", () => {
  it.each<[string, ReviewAttemptEvent, Partial<ReviewAttempt>]>([
    [
      "a load forgets who was marked and the last failure, and keeps the roster on screen",
      { type: "load-started" },
      { original: null, failed: false },
    ],
    [
      "the original person is named before the roster arrives",
      { type: "original-read", name: null, sameAssignment: false },
      { original: { name: null, sameAssignment: false } },
    ],
    ["a loaded roster frees the controls", { type: "loaded", current }, { busy: false }],
    [
      "a choice replaces the last",
      { type: "chose", status: "not_boarded" },
      { status: "not_boarded" },
    ],
    [
      "a send clears the last failure and keeps the choice",
      { type: "send-started" },
      { failed: false },
    ],
    [
      "a refusal says so and asks for the whole look again",
      { type: "refused" },
      { current: null, status: null, original: null, busy: false, failed: true },
    ],
    ["finishing frees the controls", { type: "finished" }, { busy: false }],
    ["a failure frees the controls and says so", { type: "failed" }, { busy: false, failed: true }],
    ["discarding is asked for once more", { type: "discard-asked" }, { discarding: true }],
  ])("%s", (_what, event, changed) => {
    expect(reviewAttemptReducer(OPEN, event)).toEqual({ ...OPEN, ...changed });
  });

  it("says a send that failed or was refused did not go", () => {
    expect(reviewAttemptReducer(SENDING, { type: "failed" }).failed).toBe(true);
    expect(reviewAttemptReducer(SENDING, { type: "refused" }).failed).toBe(true);
  });

  it("marks a load and a send busy", () => {
    expect(reviewAttemptReducer(REVIEW_NOT_STARTED, { type: "load-started" }).busy).toBe(true);
    expect(reviewAttemptReducer(REVIEW_NOT_STARTED, { type: "send-started" }).busy).toBe(true);
  });
});
