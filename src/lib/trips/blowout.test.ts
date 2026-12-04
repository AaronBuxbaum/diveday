import { describe, expect, it } from "vitest";
import type { Certification } from "@/db/schema";
import type { CertRequirementSource } from "@/lib/boarding/readiness";
import type { TripAdmissionEvidence } from "@/lib/bookings/trip-admission";
import {
  BLOWOUT_MAX_OFFERS,
  BLOWOUT_OFFER_HORIZON_DAYS,
  type BlowoutCandidateTrip,
  type BlowoutDiverContext,
  qualifyingAlternatives,
} from "./blowout";

const NOW = new Date("2026-08-04T12:00:00.000Z");
const CANCELLED_TRIP_ID = "00000000-0000-4000-8000-00000000dead";

function daysFromNow(days: number): Date {
  return new Date(NOW.getTime() + days * 24 * 60 * 60 * 1_000);
}

function certification(overrides: Partial<Certification> = {}): Certification {
  return {
    kind: "level",
    status: "verified",
    level: "open_water",
    specialty: null,
    expiresAt: null,
    ...overrides,
  } as Certification;
}

function evidence(overrides: Partial<TripAdmissionEvidence> = {}): TripAdmissionEvidence {
  return {
    certifications: [],
    specialtyCertifications: [],
    nitroxCertifications: [],
    ...overrides,
  };
}

function requirement(overrides: Partial<CertRequirementSource> = {}) {
  return {
    minimumCertificationIsDefault: false,
    minimumCertificationLevel: null,
    requiredSpecialties: [],
    requiresNitrox: false,
    ...overrides,
  };
}

function candidate(overrides: Partial<BlowoutCandidateTrip> = {}): BlowoutCandidateTrip {
  return {
    id: crypto.randomUUID(),
    startsAt: daysFromNow(2),
    status: "scheduled",
    capacity: 8,
    activeBookings: 2,
    courseSession: false,
    requirement: null,
    siteRequirement: null,
    ...overrides,
  };
}

/** A shop-adjudicated Open Water diver — the common carded customer. */
function openWaterDiver(overrides: Partial<BlowoutDiverContext> = {}): BlowoutDiverContext {
  return {
    evidence: evidence({ certifications: [certification()] }),
    identityUnconfirmed: false,
    bookedTripIds: [CANCELLED_TRIP_ID],
    ...overrides,
  };
}

function offers(
  candidates: BlowoutCandidateTrip[],
  diver: BlowoutDiverContext,
  extra: { horizonDays?: number; maxOffers?: number } = {},
): string[] {
  return qualifyingAlternatives({
    cancelledTripId: CANCELLED_TRIP_ID,
    now: NOW,
    candidates,
    diver,
    ...extra,
  });
}

describe("qualifyingAlternatives — the admission filter", () => {
  it("offers only the trips the diver's cards actually admit them to — 2 of 4", () => {
    const easyReef = candidate({ startsAt: daysFromNow(1) });
    const advancedWall = candidate({
      startsAt: daysFromNow(2),
      requirement: requirement({ minimumCertificationLevel: "advanced_open_water" }),
    });
    const deepWreck = candidate({
      startsAt: daysFromNow(3),
      siteRequirement: requirement({ requiredSpecialties: ["deep"] }),
    });
    const nightReef = candidate({ startsAt: daysFromNow(4) });

    expect(offers([easyReef, advancedWall, deepWreck, nightReef], openWaterDiver())).toEqual([
      easyReef.id,
      nightReef.id,
    ]);
  });

  it("qualifies for none → an empty list, never a throw (the message still sends)", () => {
    const advancedOnly = candidate({
      requirement: requirement({ minimumCertificationLevel: "advanced_open_water" }),
    });
    const nitroxOnly = candidate({ requirement: requirement({ requiresNitrox: true }) });
    expect(offers([advancedOnly, nitroxOnly], openWaterDiver())).toEqual([]);
  });

  it("admits an un-adjudicated diver everywhere admission would (unknown diver fails open)", () => {
    const advancedWall = candidate({
      requirement: requirement({ minimumCertificationLevel: "advanced_open_water" }),
    });
    const unknownDiver = openWaterDiver({ evidence: evidence() });
    expect(offers([advancedWall], unknownDiver)).toEqual([advancedWall.id]);
  });

  it("does not judge an identity-unconfirmed diver by the record's cards (H-20260724-one-person-per-email)", () => {
    const advancedWall = candidate({
      requirement: requirement({ minimumCertificationLevel: "advanced_open_water" }),
    });
    expect(offers([advancedWall], openWaterDiver({ identityUnconfirmed: true }))).toEqual([
      advancedWall.id,
    ]);
  });
});

describe("qualifyingAlternatives — a diver in training (issue #2058)", () => {
  const advancedWall = (days: number) =>
    candidate({
      startsAt: daysFromNow(days),
      requirement: requirement({ minimumCertificationLevel: "advanced_open_water" }),
    });
  const advancedCourse = (finishesInDays: number) => ({
    personId: "p",
    tripId: "advanced-course",
    level: "advanced_open_water" as const,
    finishesAt: daysFromNow(finishesInDays),
  });

  it("offers a departure after a booked course that reaches its level, as the booking door sells it", () => {
    const after = advancedWall(5);
    expect(offers([after], openWaterDiver({ courseSeats: [advancedCourse(3)] }))).toEqual([
      after.id,
    ]);
  });

  it("never offers one the course does not reach in time, nor on a course already over", () => {
    const before = advancedWall(2);
    expect(offers([before], openWaterDiver({ courseSeats: [advancedCourse(3)] }))).toEqual([]);
    const ended = advancedCourse(-1);
    expect(offers([advancedWall(5)], openWaterDiver({ courseSeats: [ended] }))).toEqual([]);
  });

  it("never counts a course that certifies less than the departure asks", () => {
    const rescue = candidate({
      startsAt: daysFromNow(5),
      requirement: requirement({ minimumCertificationLevel: "rescue" }),
    });
    expect(offers([rescue], openWaterDiver({ courseSeats: [advancedCourse(3)] }))).toEqual([]);
  });
});

describe("qualifyingAlternatives — offerability", () => {
  it("never offers the canceled trip itself, whatever state its row arrives in", () => {
    const ghost = candidate({ id: CANCELLED_TRIP_ID, status: "scheduled" });
    const real = candidate();
    expect(offers([ghost, real], openWaterDiver())).toEqual([real.id]);
  });

  it("excludes a full trip — a seatless offer is a second disappointment", () => {
    const full = candidate({ capacity: 4, activeBookings: 4 });
    const oneSeatLeft = candidate({ capacity: 4, activeBookings: 3 });
    expect(offers([full, oneSeatLeft], openWaterDiver())).toEqual([oneSeatLeft.id]);
  });

  it("excludes canceled and already-departed candidates", () => {
    const alsoBlownOut = candidate({ status: "cancelled" });
    const departedDaysAgo = candidate({ startsAt: daysFromNow(-1) });
    const departedTwoHoursAgo = candidate({
      startsAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1000),
    });
    const departingRightNow = candidate({ startsAt: NOW });
    const upcoming = candidate();
    expect(
      offers(
        [alsoBlownOut, departedDaysAgo, departedTwoHoursAgo, departingRightNow, upcoming],
        openWaterDiver(),
      ),
    ).toEqual([departingRightNow.id, upcoming.id]);
  });

  it("excludes course sessions — enrollment is not a charter-seat replacement", () => {
    const courseSession = candidate({ courseSession: true });
    const charter = candidate();
    expect(offers([courseSession, charter], openWaterDiver())).toEqual([charter.id]);
  });

  it("excludes trips past the offer horizon", () => {
    const nextSeason = candidate({ startsAt: daysFromNow(BLOWOUT_OFFER_HORIZON_DAYS + 1) });
    const insideHorizon = candidate({ startsAt: daysFromNow(BLOWOUT_OFFER_HORIZON_DAYS - 1) });
    expect(offers([nextSeason, insideHorizon], openWaterDiver())).toEqual([insideHorizon.id]);
  });

  it("never offers a trip the diver already holds a seat on", () => {
    const alreadyBooked = candidate();
    const fresh = candidate();
    const diver = openWaterDiver({ bookedTripIds: [CANCELLED_TRIP_ID, alreadyBooked.id] });
    expect(offers([alreadyBooked, fresh], diver)).toEqual([fresh.id]);
  });
});

describe("qualifyingAlternatives — ordering and cap", () => {
  it("returns soonest-first, capped at the offer maximum", () => {
    const byDay = [4, 1, 3, 2, 5].map((day) => candidate({ startsAt: daysFromNow(day) }));
    const result = offers(byDay, openWaterDiver());
    expect(result).toHaveLength(BLOWOUT_MAX_OFFERS);
    const startById = new Map(byDay.map((trip) => [trip.id, trip.startsAt.getTime()]));
    expect(result.map((id) => startById.get(id))).toEqual(
      [1, 2, 3].map((day) => daysFromNow(day).getTime()),
    );
  });

  it("breaks a same-minute tie on id, so the cap keeps the same departure whatever order they arrive in (issue #2176)", () => {
    const pair = [
      candidate({ id: "00000000-0000-4000-8000-00000000000b" }),
      candidate({ id: "00000000-0000-4000-8000-00000000000a" }),
    ];
    for (const order of [pair, [...pair].reverse()]) {
      expect(offers(order, openWaterDiver(), { maxOffers: 1 })).toEqual([
        "00000000-0000-4000-8000-00000000000a",
      ]);
    }
  });

  it("honors a caller-supplied cap and horizon", () => {
    const trips = [1, 2, 3].map((day) => candidate({ startsAt: daysFromNow(day) }));
    expect(offers(trips, openWaterDiver(), { maxOffers: 1 })).toEqual([trips[0].id]);
    expect(offers(trips, openWaterDiver(), { horizonDays: 1 })).toEqual([trips[0].id]);
  });
});

describe("qualifyingAlternatives — the seat's own type (ADR 20261007-participant-types)", () => {
  it("never offers a diver a boat whose diver seats are all taken", () => {
    // Regression (dive-domain review, PR #2224): the offer read only the boat's
    // capacity, so a diver was sent to a departure that would refuse them.
    const diversFull = candidate({
      capacity: 8,
      activeBookings: 4,
      activeDivers: 4,
      diverCapacity: 4,
    });
    const room = candidate({ capacity: 8, activeBookings: 4, activeDivers: 3, diverCapacity: 4 });
    expect(offers([diversFull, room], openWaterDiver())).toEqual([room.id]);
  });

  it("offers a snorkeler the boat whose diver seats are taken, if it sells a snorkeler's seat", () => {
    const diversFull = candidate({
      capacity: 8,
      activeBookings: 4,
      activeDivers: 4,
      diverCapacity: 4,
      snorkelerPriceCents: 4_500,
    });
    expect(offers([diversFull], openWaterDiver({ participantType: "snorkeler" }))).toEqual([
      diversFull.id,
    ]);
  });

  it("offers a rider only departures that sell a rider's seat", () => {
    const noRiders = candidate({ riderPriceCents: null });
    const riders = candidate({ riderPriceCents: 2_500 });
    expect(offers([noRiders, riders], openWaterDiver({ participantType: "rider" }))).toEqual([
      riders.id,
    ]);
  });

  it("asks a rider for no card on a gated departure", () => {
    const gated = candidate({
      riderPriceCents: 0,
      requirement: requirement({ minimumCertificationLevel: "advanced_open_water" }),
    });
    expect(offers([gated], openWaterDiver())).toEqual([]);
    expect(offers([gated], openWaterDiver({ participantType: "rider" }))).toEqual([gated.id]);
  });
});

it("prioritizes staff-selected eligible shore/pool departures without displacing eligibility", () => {
  const ordinary = candidate({ id: "boat", startsAt: daysFromNow(1), diveMode: "boat" });
  const shore = candidate({ id: "shore", startsAt: daysFromNow(5), diveMode: "shore" });
  const pool = candidate({ id: "pool", startsAt: daysFromNow(4), diveMode: "pool" });
  const full = candidate({
    id: "full-pool",
    startsAt: daysFromNow(2),
    diveMode: "pool",
    capacity: 2,
    activeBookings: 2,
  });
  expect(
    qualifyingAlternatives({
      cancelledTripId: CANCELLED_TRIP_ID,
      now: NOW,
      candidates: [ordinary, shore, pool, full],
      diver: openWaterDiver(),
      preferredTripIds: [shore.id, pool.id, full.id],
      maxOffers: 2,
    }),
  ).toEqual([pool.id, shore.id]);
  expect(
    qualifyingAlternatives({
      cancelledTripId: CANCELLED_TRIP_ID,
      now: NOW,
      candidates: [ordinary, shore, pool],
      diver: openWaterDiver(),
      preferredTripIds: [],
    }),
  ).toEqual([ordinary.id, pool.id, shore.id]);
});
