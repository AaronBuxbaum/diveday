import { describe, expect, it } from "vitest";
import type { Certification } from "@/db/schema";
import { aCertification } from "@/test/cards";
import { levelStanding, type StandingEvidence } from "./readiness/standing";

const NOW = new Date("2026-06-01T12:00:00Z");
const HOUR = 60 * 60 * 1000;

function card(over: Partial<Certification> = {}): Certification {
  return aCertification({
    status: "verified",
    level: "open_water",
    deletedAt: null,
    selfDeclaredAt: null,
    identifier: "N1",
    ...over,
  });
}

const evidence = (over: Partial<StandingEvidence> = {}): StandingEvidence => ({
  certifications: [],
  specialtyCertifications: [],
  nitroxCertifications: [],
  now: NOW,
  ...over,
});

const advanced = "advanced_open_water" as const;

describe("levelStanding at the boarding threshold, at its edges", () => {
  it("names an ended course only on a blocker its card would clear, not on a self-declared card", () => {
    const blocker = levelStanding(
      advanced,
      evidence({
        certifications: [card({ status: "pending", identifier: null, selfDeclaredAt: NOW })],
        coursesEnded: [
          { level: advanced, finishesAt: new Date(NOW.getTime() - HOUR), tripId: "t1" },
        ],
      }),
      "verified",
    );
    expect(blocker).toEqual({ code: "certification_self_declared" });
  });

  it("counts a course as still ahead only while it has not finished", () => {
    const finishingNow = levelStanding(
      advanced,
      evidence({ certificationsInTraining: [{ level: advanced, finishesAt: NOW }] }),
      "verified",
    );
    expect(finishingNow?.code).toBe("certification_missing");
  });

  it("counts a course ahead only when it certifies the level the boat asks", () => {
    const lowerCourse = levelStanding(
      advanced,
      evidence({
        certificationsInTraining: [
          { level: "open_water", finishesAt: new Date(NOW.getTime() + HOUR) },
        ],
      }),
      "verified",
    );
    expect(lowerCourse?.code).toBe("certification_missing");
  });

  it("reads a lower pending card nobody typed and nobody numbered as missing, not as a self-declaration", () => {
    const unnumbered = levelStanding(
      advanced,
      evidence({ certifications: [card({ status: "pending", identifier: null })] }),
      "verified",
    );
    expect(unnumbered?.code).toBe("certification_missing");
  });
});
