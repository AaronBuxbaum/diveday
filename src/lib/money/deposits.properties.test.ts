/**
 * Properties of `cancellationWindowOutcome` (src/lib/money/deposits.ts): when an
 * automated cancellation returns the money. Example tests: deposits.test.ts.
 */
import * as fc from "fast-check";
import { describe, expect } from "vitest";
import { arbMoment, property } from "@/test/property";
import { cancellationWindowOutcome } from "./deposits";

const HOUR = 60 * 60 * 1000;

describe("cancellationWindowOutcome", () => {
  /**
   * A refund automates only inside the stated window: money comes back only
   * when the shop stated a window and the cancellation is before its
   * deadline; at or after the deadline the seat is forfeit and nothing moves.
   */
  property(
    "refunds only before the stated deadline",
    [
      arbMoment,
      fc.integer({ min: 0, max: 24 * 30 }),
      fc.integer({ min: -3 * HOUR, max: 3 * HOUR }),
    ],
    (startsAt, hours, fromDeadline) => {
      const now = new Date(startsAt.getTime() - hours * HOUR + fromDeadline);
      const stated = fromDeadline < 0 ? "refund" : "forfeit";
      expect(cancellationWindowOutcome({ startsAt, cancellationWindowHours: hours }, now)).toBe(
        hours > 0 ? stated : "no_policy",
      );
    },
  );

  property("never automates with no stated window", [arbMoment, arbMoment], (startsAt, now) => {
    expect(cancellationWindowOutcome({ startsAt, cancellationWindowHours: null }, now)).toBe(
      "no_policy",
    );
  });
});
