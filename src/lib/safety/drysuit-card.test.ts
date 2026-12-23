import { describe, expect, it } from "vitest";
import type { SpecialtyCertification } from "@/db/schema";
import { calculateReadiness } from "@/lib/boarding/readiness";
import { aSpecialtyCertification } from "@/test/reviewed-cards";
import { aTripRequirement } from "@/test/trip-requirement";
import { aWaiverRecord } from "@/test/waiver-record";
import { checkDrysuitCard } from "./drysuit-card";

function specialty(overrides: Partial<SpecialtyCertification> = {}): SpecialtyCertification {
  return aSpecialtyCertification({ specialty: "drysuit", status: "verified", ...overrides });
}

describe("checkDrysuitCard", () => {
  it("says nothing about a diver who is not in a drysuit", () => {
    expect(checkDrysuitCard(false, [], null)).toEqual({ status: "ok" });
  });

  it("names the gap when a diver in a drysuit has no drysuit card on file", () => {
    expect(checkDrysuitCard(true, [], null)).toEqual({ status: "no_card" });
  });

  it("still names it when the only cards on file are other specialties", () => {
    // The whole point: `deep` says nothing about venting a suit on the way up.
    expect(checkDrysuitCard(true, [specialty({ specialty: "deep" })], null)).toEqual({
      status: "no_card",
    });
  });

  it("stays quiet for a diver who holds the card", () => {
    expect(checkDrysuitCard(true, [specialty()], null)).toEqual({ status: "ok" });
  });

  it("separates a card awaiting review from no card at all", () => {
    // "One tap from cleared" and "nothing on file" are different jobs for the
    // staffer reading the roster, the same split `specialtyBlocker` makes.
    expect(checkDrysuitCard(true, [specialty({ status: "pending" })], null)).toEqual({
      status: "unconfirmed",
    });
  });

  it("holds an unconfirmed import open, exactly as the gate does", () => {
    const imported = specialty({ importedAt: new Date("2026-01-01") });
    expect(checkDrysuitCard(true, [imported], null)).toEqual({ status: "unconfirmed" });
    expect(
      checkDrysuitCard(true, [{ ...imported, reviewedAt: new Date("2026-02-01") }], null),
    ).toEqual({
      status: "ok",
    });
  });

  it("is never a gate: diving dry uncarded cannot block a diver", () => {
    // The advisory and the readiness engine are different instruments. A shop
    // that wants the suit gated requires the `drysuit` specialty on the site or
    // the trip; nothing here may do it for them.
    const readiness = calculateReadiness({
      participantType: "diver",
      timezone: "UTC",
      requirement: aTripRequirement({
        requiresWaiver: true,
        minimumCertificationLevel: null,
        requiredSpecialties: [],
      }),
      waiver: aWaiverRecord({ status: "completed" }),
      certifications: [],
      specialtyCertifications: [],
      paymentStatus: "paid",
      now: new Date("2026-09-12T12:00:00.000Z"),
    });
    expect(checkDrysuitCard(true, [], null)).toEqual({ status: "no_card" });
    expect(readiness.status).toBe("ready");
  });

  describe("staff-observed drysuit experience (#2136)", () => {
    const seen = new Date("2026-10-01T09:00:00.000Z");

    it("clears the advisory for a diver in a drysuit with no card", () => {
      expect(checkDrysuitCard(true, [], seen)).toEqual({ status: "ok" });
    });

    it("leaves an unconfirmed drysuit card firing: confirming the card is the fix (F4)", () => {
      expect(checkDrysuitCard(true, [specialty({ status: "pending" })], seen)).toEqual({
        status: "unconfirmed",
      });
      const imported = specialty({ importedAt: new Date("2026-01-01") });
      expect(checkDrysuitCard(true, [imported], seen)).toEqual({ status: "unconfirmed" });
    });

    it("still fires without the fact", () => {
      expect(checkDrysuitCard(true, [], null)).toEqual({ status: "no_card" });
      expect(checkDrysuitCard(true, [specialty({ specialty: "deep" })], null)).toEqual({
        status: "no_card",
      });
    });

    it("is not a card: a trip requiring the drysuit specialty still refuses", () => {
      // The fact lives on the person, never in `cards` (kind = specialty), so the
      // readiness gate cannot see it. Seen-diving-dry clears a warning only.
      const readiness = calculateReadiness({
        participantType: "diver",
        timezone: "UTC",
        requirement: aTripRequirement({
          requiresWaiver: false,
          minimumCertificationLevel: null,
          requiredSpecialties: ["drysuit"],
        }),
        waiver: null,
        certifications: [],
        specialtyCertifications: [],
        paymentStatus: "paid",
        now: new Date("2026-10-02T12:00:00.000Z"),
      });
      expect(checkDrysuitCard(true, [], seen)).toEqual({ status: "ok" });
      expect(readiness.status).not.toBe("ready");
    });
  });
});
