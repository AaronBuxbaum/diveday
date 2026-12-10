import { describe, expect, it } from "vitest";
import {
  CERTIFICATION_LEVELS,
  certificationRank,
  higherCertificationLevel,
} from "./certification-levels";

describe("certificationRank", () => {
  it("counts the ladder from 1, in the ladder's own order", () => {
    expect(CERTIFICATION_LEVELS.map(certificationRank)).toEqual(
      CERTIFICATION_LEVELS.map((_level, index) => index + 1),
    );
    expect(certificationRank("open_water")).toBe(1);
  });
});

describe("higherCertificationLevel", () => {
  it("picks the level further up the ladder, whichever side it is on", () => {
    for (const [low, lower] of CERTIFICATION_LEVELS.entries()) {
      for (const higher of CERTIFICATION_LEVELS.slice(low)) {
        expect(higherCertificationLevel(lower, higher)).toBe(higher);
        expect(higherCertificationLevel(higher, lower)).toBe(higher);
      }
    }
  });

  it("lets a missing level lose to any level, and two missing levels be none", () => {
    expect(higherCertificationLevel(null, "rescue")).toBe("rescue");
    expect(higherCertificationLevel("rescue", undefined)).toBe("rescue");
    expect(higherCertificationLevel(null, undefined)).toBeNull();
  });
});
