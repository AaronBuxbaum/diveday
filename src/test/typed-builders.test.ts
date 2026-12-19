import { getTableColumns } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cards } from "@/db/schema/certifications";
import { peopleWithRemoved } from "@/db/schema/core";
import { diveSites } from "@/db/schema/dive-sites";
import { rentalFitProfiles } from "@/db/schema/gear";
import { tripDives } from "@/db/schema/trips";
import { aLevelCard, aNitroxCard, aSpecialtyCard } from "@/test/cards";
import { aCreature, aDiveBriefing, aDiveSite, aTripDive } from "@/test/dive-briefing";
import { aDiverProfile, aPerson, aRentalFit } from "@/test/diver-profile";

const columnsOf = (table: Parameters<typeof getTableColumns>[0]) =>
  Object.keys(getTableColumns(table)).sort();

function expectComplete(row: object, table: Parameters<typeof getTableColumns>[0]) {
  expect(Object.keys(row)).toEqual(expect.arrayContaining(columnsOf(table)));
  expect(Object.values(row)).not.toContain(undefined);
}

describe("the typed test builders", () => {
  it("name every column of the row they stand for", () => {
    expectComplete(aPerson(), peopleWithRemoved);
    expectComplete(aRentalFit(), rentalFitProfiles);
    expectComplete(aDiveSite(), diveSites);
    expectComplete(aTripDive(), tripDives);
    expectComplete(aLevelCard(), cards);
    expectComplete(aSpecialtyCard(), cards);
    expectComplete(aNitroxCard(), cards);
  });

  it("give a diver record every key the reader returns, none undefined", () => {
    const profile = aDiverProfile();
    expect(Object.keys(profile).sort()).toEqual(
      [
        "adultAttestedByName",
        "bookingPayments",
        "bookings",
        "certifications",
        "diverMedicalForm",
        "drysuitExperienceSeenByName",
        "friendsBrought",
        "holdsStaffRole",
        "medicalEarlierReferral",
        "minorDeclared",
        "noCertificationClearedByName",
        "nitroxCertifications",
        "orders",
        "person",
        "priorVisits",
        "rentalFit",
        "specialtyCertifications",
        "waiver",
        "waiverChannels",
        "waiverRequest",
        "waiverSealFailed",
      ].sort(),
    );
    expect(Object.values(profile)).not.toContain(undefined);
  });

  it("let a stated value win, and merge a person's columns into the complete row", () => {
    const profile = aDiverProfile({
      person: { fullName: "Mira Castellanos", dateOfBirth: "1990-04-12" },
      rentalFit: null,
      waiver: { state: "lapsed", signedAt: new Date("2025-01-01T00:00:00Z") },
    });
    expect(profile.person.fullName).toBe("Mira Castellanos");
    expect(profile.person.dateOfBirth).toBe("1990-04-12");
    expect(profile.person.shopId).toBe(aPerson().shopId);
    expect(profile.rentalFit).toBeNull();
    expect(profile.waiver.state).toBe("lapsed");
    expect(aLevelCard({ status: "verified", level: "rescue" })).toMatchObject({
      kind: "level",
      status: "verified",
      level: "rescue",
    });
  });

  it("build a briefing whose site and dive are complete, or no site when stated", () => {
    const briefing = aDiveBriefing({ dive: { diveNumber: 2 }, diveSite: { maxDepthMeters: 30 } });
    expect(briefing.dive.diveNumber).toBe(2);
    expect(briefing.diveSite?.maxDepthMeters).toBe(30);
    expect(briefing.diveSite?.name).toBe(aDiveSite().name);
    expect(briefing.creatures).toEqual([]);
    expect(aDiveBriefing({ diveSite: null }).diveSite).toBeNull();
    expect(aCreature({ name: "Hogfish" }).name).toBe("Hogfish");
  });
});
