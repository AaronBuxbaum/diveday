import { describe, expect, it } from "vitest";
import { overriddenRefusal } from "./medical-mark";

import { completedWaiver, SIGN_NOW } from "./waivers.test-support";

const DAY = 24 * 60 * 60_000;
const answeredAt = new Date(SIGN_NOW.getTime() - 5 * DAY);

const refused = completedWaiver({
  id: "refused",
  status: "medical_review",
  signedAt: new Date(SIGN_NOW.getTime() - 9 * DAY),
  medicalClearanceDeclinedAt: answeredAt,
  medicalClearanceEvaluatedOn: "2026-07-12",
});
const clearedAt = (at: Date, evaluatedOn = "2026-07-12") =>
  completedWaiver({
    id: "cleared",
    signedAt: new Date(SIGN_NOW.getTime() - 8 * DAY),
    medicalClearedAt: at,
    medicalClearanceEvaluatedOn: evaluatedOn,
  });
const standing = completedWaiver({ id: "standing" });
const refusalUnder = (clearance: ReturnType<typeof clearedAt>) =>
  overriddenRefusal(standing, [refused, clearance])?.recordId ?? null;

describe("a physician's yes against a physician's no", () => {
  it("leaves the no standing when both were recorded at one instant for one day", () => {
    expect(refusalUnder(clearedAt(answeredAt))).toBe("refused");
  });

  it("answers the no once it was recorded any later, down to a millisecond", () => {
    expect(refusalUnder(clearedAt(new Date(answeredAt.getTime() + 1)))).toBeNull();
    expect(refusalUnder(clearedAt(new Date(answeredAt.getTime() - 1)))).toBe("refused");
  });

  it("goes by the day of the evaluation before the moment it was recorded", () => {
    expect(refusalUnder(clearedAt(new Date(answeredAt.getTime() + DAY), "2026-07-11"))).toBe(
      "refused",
    );
    expect(refusalUnder(clearedAt(new Date(answeredAt.getTime() - DAY), "2026-07-13"))).toBeNull();
  });
});
