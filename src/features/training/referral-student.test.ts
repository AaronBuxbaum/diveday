import { describe, expect, it } from "vitest";
import { parseReferralPaper, REFERRAL_PAPERS } from "./referral-student";

describe("referral papers", () => {
  it("names its two papers and reads nothing else from a form", () => {
    expect(REFERRAL_PAPERS).toEqual(["form", "record"]);
    expect(parseReferralPaper("form")).toBe("form");
    expect(parseReferralPaper("record")).toBe("record");
    expect(parseReferralPaper("medical")).toBeNull();
    expect(parseReferralPaper(undefined)).toBeNull();
  });
});
