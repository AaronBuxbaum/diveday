import { describe, expect, it } from "vitest";
import { REQUIRABLE_CERTIFICATION_LEVELS as VIA_READINESS } from "@/lib/boarding/readiness";
import {
  CERTIFICATION_LEVELS,
  highestCertificationLevel,
  isCertificationLevel,
  REQUIRABLE_CERTIFICATION_LEVELS,
} from "./certification-levels";

describe("highestCertificationLevel", () => {
  it("names the highest rung, whatever order they come in", () => {
    expect(highestCertificationLevel(["rescue", "open_water", null, undefined])).toBe("rescue");
    expect(highestCertificationLevel(["open_water", "instructor", "rescue"])).toBe("instructor");
    expect(highestCertificationLevel([null, undefined])).toBeUndefined();
  });
});

describe("the certification ladder leaf", () => {
  it("names a rung only by its exact code", () => {
    for (const level of CERTIFICATION_LEVELS) expect(isCertificationLevel(level)).toBe(true);
    expect(isCertificationLevel("openWater")).toBe(false);
    expect(isCertificationLevel("none_declared")).toBe(false);
    expect(isCertificationLevel("toString")).toBe(false);
  });

  it("is the same list `readiness.ts` hands its callers", () => {
    // The re-export is what keeps every existing caller unchanged, so a
    // divergence here would be a second, silently different ladder.
    expect(VIA_READINESS).toBe(REQUIRABLE_CERTIFICATION_LEVELS);
  });

  it("keeps the full ordered ladder separate from the requirable subset", () => {
    expect(CERTIFICATION_LEVELS).toEqual([
      "open_water",
      "advanced_open_water",
      "rescue",
      "divemaster",
      "instructor",
    ]);
    expect(REQUIRABLE_CERTIFICATION_LEVELS).toEqual(CERTIFICATION_LEVELS.slice(0, 3));
  });

  it("stops at rescue, and never offers a working rating", () => {
    // The domain rule the list exists for: a shop may demand a
    // recreational rung of a paying diver, never a professional one.
    expect([...REQUIRABLE_CERTIFICATION_LEVELS]).toEqual([
      "open_water",
      "advanced_open_water",
      "rescue",
    ]);
    const professional: string[] = ["divemaster", "instructor"];
    for (const level of REQUIRABLE_CERTIFICATION_LEVELS) {
      expect(professional).not.toContain(level);
    }
  });
});
