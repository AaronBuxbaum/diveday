import { getTableColumns, getViewSelectedFields } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { boats } from "@/db/schema/boats";
import { bookings } from "@/db/schema/bookings";
import { cards, priorVisits } from "@/db/schema/certifications";
import { peopleWithRemoved, shops } from "@/db/schema/core";
import { courses } from "@/db/schema/courses";
import { diveSites } from "@/db/schema/dive-sites";
import { rentalFitProfiles } from "@/db/schema/gear";
import { inboundMessages, staffReplies } from "@/db/schema/notifications";
import { orders } from "@/db/schema/orders";
import { bookingPayments } from "@/db/schema/payments";
import { executedDives, tripDives, tripRequirements, tripsWithDeleted } from "@/db/schema/trips";
import { waiverRecords } from "@/db/schema/waivers";
import {
  isCompletedWaiverCurrent,
  releaseLapseForBooking,
  WAIVER_SIGNATURE_VALIDITY_MS,
} from "@/lib/waivers/waivers";
import { aBoat } from "@/test/boat";
import { aCertification, aLevelCard, aNitroxCard, aSpecialtyCard } from "@/test/cards";
import { aCreature, aDiveBriefing, aDiveSite, aTripDive } from "@/test/dive-briefing";
import {
  aBookingPayment,
  anOrder,
  aProfileBookingPayment,
  aProfileOrder,
} from "@/test/diver-money";
import {
  aBookableDiver,
  aDiverProfile,
  aPerson,
  aPriorVisit,
  aRentalFit,
  aSignedWaiver,
} from "@/test/diver-profile";
import { anExecutedDive } from "@/test/executed-dive";
import {
  aManifestCrewMember,
  aManifestDiver,
  aMedicalWaiverMark,
  aTripManifest,
} from "@/test/manifest";
import {
  anOfflineChecklistEvent,
  anOfflineDiver,
  anOfflineManifestEnvelope,
  anOfflineRollCallEvent,
} from "@/test/offline-manifest";
import { aProfileBooking } from "@/test/profile-booking";
import { aReadinessRow } from "@/test/readiness-row";
import { aLiveReadyPage, aPartySeatClaim } from "@/test/ready-page";
import { aNitroxCertification, aSpecialtyCertification } from "@/test/reviewed-cards";
import { aBooking, aRosterEntry } from "@/test/roster";
import { aShop } from "@/test/shop";
import { anInboundMessage, aStaffReply } from "@/test/thread-entry";
import { aCourse, aTrip, aTripRow } from "@/test/trip";
import { aTripRequirement } from "@/test/trip-requirement";
import { anUpcomingTrip } from "@/test/upcoming-trip";
import { aWaiverRecord } from "@/test/waiver-record";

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
    expectComplete(aTripRequirement(), tripRequirements);
    expectComplete(aWaiverRecord(), waiverRecords);
    expectComplete(aCourse(), courses);
    expectComplete(aBoat(), boats);
    expectComplete(anInboundMessage(), inboundMessages);
    expectComplete(aStaffReply(), staffReplies);
    expectComplete(aBooking(), bookings);
    expectComplete(aShop(), shops);
    expectComplete(anExecutedDive(), executedDives);
    expectComplete(aCertification(), cards);
    expectComplete(aSpecialtyCertification(), cards);
    expectComplete(aNitroxCertification(), cards);
    expectComplete(aTripRow(), tripsWithDeleted);
    expectComplete(anUpcomingTrip(), tripsWithDeleted);
    expectComplete(aReadinessRow().booking, bookings);
    expectComplete(aReadinessRow().person, peopleWithRemoved);
    expectComplete(aProfileBooking().booking, bookings);
    expectComplete(aProfileBooking().trip, tripsWithDeleted);
    expectComplete(aBookableDiver().person, peopleWithRemoved);
    expectComplete(anOrder(), orders);
    expectComplete(
      aProfileOrder({ order: { bookingId: "booking-1" } }).trip ?? {},
      tripsWithDeleted,
    );
    expectComplete(aPriorVisit(), priorVisits);
    expectComplete(aProfileBookingPayment().booking, bookings);
    expectComplete(aProfileBookingPayment().trip, tripsWithDeleted);
    const paymentColumns = Object.keys(getViewSelectedFields(bookingPayments)).sort();
    expect(Object.keys(aBookingPayment()).sort()).toEqual(paymentColumns);
    expect(Object.values(aBookingPayment())).not.toContain(undefined);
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

  it("give a departure every key the trip page reads, its teaching note left out", () => {
    const teachingNote = columnsOf(tripsWithDeleted).filter((key) =>
      key.startsWith("courseTeachingNote"),
    );
    const read = columnsOf(tripsWithDeleted).filter((key) => !teachingNote.includes(key));
    expect(teachingNote.length).toBeGreaterThan(0);
    expect(Object.keys(aTrip())).toEqual(expect.arrayContaining(read));
    for (const key of teachingNote) expect(aTrip()).not.toHaveProperty(key);
    expect(Object.values(aTrip())).not.toContain(undefined);
  });

  it("seat a departure's sale at its stated capacity, and build its course and site whole", () => {
    expect(aTrip({ capacity: 6 })).toMatchObject({ capacity: 6, sellableCapacity: 6 });
    const session = aTrip({ course: { title: "Rescue Diver" }, diveSite: { name: "Molasses" } });
    expect(session.course?.title).toBe("Rescue Diver");
    expect(session.course?.slug).toBe(aCourse().slug);
    expect(session.diveSite?.name).toBe("Molasses");
    expect(session.diveSite?.shopId).toBe(aDiveSite().shopId);
    expect(aTrip()).toMatchObject({ course: null, diveSite: null });
  });

  it("copy a requirement's specialties so a frozen list never reaches the row", () => {
    const frozen = Object.freeze(["deep"] as const);
    const requirement = aTripRequirement({ requiredSpecialties: frozen });
    expect(requirement.requiredSpecialties).toEqual(["deep"]);
    expect(requirement.requiredSpecialties).not.toBe(frozen);
    expect(aTripRequirement({ requiresWaiver: false }).requiresWaiver).toBe(false);
  });

  it("move a release's received time with its signature, so a later signature still stands", () => {
    const now = new Date("2026-07-18T12:00:00.000Z");
    const release = aWaiverRecord({ signedAt: new Date("2026-07-11T12:00:00.000Z") });
    expect(release.completedAt).toEqual(release.signedAt);
    expect(release.consentedAt).toEqual(release.signedAt);
    expect(isCompletedWaiverCurrent(release, 1, now)).toBe(true);
    expect(
      releaseLapseForBooking({
        bookingWaiver: release,
        personSignedWaivers: [release],
        currentTemplateVersion: 1,
        now,
        startsAt: new Date("2026-07-19T12:00:00.000Z"),
        endsAt: new Date("2026-07-19T16:00:00.000Z"),
      }),
    ).toBeNull();
  });

  it("build releases the table's signature and referral checks accept, in every status", () => {
    for (const status of ["pending", "completed", "medical_review"] as const) {
      const release = aWaiverRecord({ status });
      const signed = release.signedAt !== null;
      expect(signed).toBe(status !== "pending");
      expect(
        [release.consentedAt, release.signatureMethod, release.completedAt].map(
          (field) => field !== null,
        ),
      ).toEqual([signed, signed, signed]);
      expect(release.medicalReviewRequired).toBe(status === "medical_review");
    }
  });

  it("build a release signed whole and a roster seat from a complete booking and person", () => {
    const release = aWaiverRecord();
    expect(release.status).toBe("completed");
    expect(release.signedAt).toEqual(release.completedAt);
    const pending = aWaiverRecord({ status: "pending" });
    expect([
      pending.signedAt,
      pending.consentedAt,
      pending.completedAt,
      pending.signedName,
      pending.signatureMethod,
    ]).toEqual([null, null, null, null, null]);
    const entry = aRosterEntry({
      booking: { status: "no_show" },
      person: { fullName: "Ada Osei" },
    });
    expect(entry.booking.status).toBe("no_show");
    expect(entry.booking.tripId).toBe(aBooking().tripId);
    expect(entry.person.fullName).toBe("Ada Osei");
    expect(entry.checkedIn).toBe(false);
  });

  it("leave no field of a page, envelope, manifest or claim undefined", () => {
    for (const built of [
      aLiveReadyPage(),
      aLiveReadyPage().detail,
      aPartySeatClaim(),
      anOfflineManifestEnvelope(),
      anOfflineRollCallEvent(),
      anOfflineChecklistEvent(),
      anOfflineDiver(),
      aMedicalWaiverMark(),
      aManifestCrewMember(),
      aTripManifest(),
      aReadinessRow(),
      aProfileBooking(),
    ]) {
      expect(Object.values(built)).not.toContain(undefined);
    }
    const { rollCall, ...seat } = aManifestDiver();
    expect(rollCall).toBeUndefined();
    expect(Object.values(seat)).not.toContain(undefined);
  });

  it("fail closed: a built readiness answer blocks until a test states otherwise", () => {
    for (const readiness of [aLiveReadyPage().detail.readiness, aReadinessRow().readiness]) {
      expect(readiness.status).toBe("blocked");
    }
    expect(aManifestDiver().readiness.status).toBe("blocked");
    expect(anOfflineDiver().readiness.status).toBe("blocked");
    expect(anOfflineDiver({ bookingId: "booking-9" }).readiness.status).toBe("blocked");
    expect(aReadinessRow().seatWaiver.standing).toBe("none");
  });

  it("read a readiness row's seat waiver word from the row's own release", () => {
    const release = aWaiverRecord();
    expect(aReadinessRow({ waiver: release, bookingWaiver: release }).seatWaiver).toEqual({
      standing: "signed",
      control: "signed",
      refusalRetired: false,
    });
    const pending = aWaiverRecord({ status: "pending" });
    expect(aReadinessRow({ waiver: pending, bookingWaiver: pending }).seatWaiver.standing).toBe(
      "awaiting_signature",
    );
  });

  it("merge a ready page's nested overrides into its complete parts", () => {
    const page = aLiveReadyPage({
      shop: { currency: "eur" },
      detail: {
        shop: { name: "Blue Mantis" },
        trip: { startsAt: new Date("2026-07-21T12:00:00Z") },
      },
    });
    expect(page.shop.currency).toBe("eur");
    expect(page.shop.slug).toBe(aLiveReadyPage().shop.slug);
    expect(page.detail.shop).toEqual({ name: "Blue Mantis", timezone: "America/New_York" });
    expect(page.detail.trip.endsAt.getTime()).toBeGreaterThan(page.detail.trip.startsAt.getTime());
    expectComplete(page.detail.requirement ?? {}, tripRequirements);
  });

  it("build cards and marks the table's checks and the engine's derivations accept", () => {
    const reviewed = aCertification({ status: "verified" });
    expect([reviewed.reviewedAt, reviewed.reviewedByPersonId].every(Boolean)).toBe(true);
    for (const build of [aSpecialtyCertification, aNitroxCertification]) {
      const seen = build({ status: "verified" });
      expect([seen.reviewedAt, seen.reviewedByPersonId].every(Boolean)).toBe(true);
    }
    const imported = aCertification({ status: "verified", importedAt: new Date("2026-06-02") });
    expect([imported.reviewedAt, imported.reviewedByPersonId]).toEqual([null, null]);
    expect(aCertification()).toMatchObject({ kind: "level", specialty: null, status: "pending" });
    const referral = { recordId: "w-1", personId: "p-1", at: new Date("2026-05-01T12:00:00Z") };
    expect(aMedicalWaiverMark({ overriddenReferral: referral }).overriddenReferralAt).toEqual(
      referral.at,
    );
    expect(aMedicalWaiverMark().overriddenReferralAt).toBeNull();
  });

  it("put a departure's sale, a seat's dates and a saved copy's parts where the real readers do", () => {
    expect(anUpcomingTrip({ capacity: 6 })).toMatchObject({ capacity: 6, sellableCapacity: 6 });
    expect(anUpcomingTrip({ course: { slug: "rescue" } }).course?.title).toBe(aCourse().title);
    const seat = aProfileBooking({ trip: { startsAt: new Date("2026-10-20T13:00:00Z") } });
    expect(seat.trip.endsAt.getTime()).toBeGreaterThan(seat.trip.startsAt.getTime());
    const copy = anOfflineManifestEnvelope({ snapshot: { snapshotId: "other-copy" } });
    expect(copy.snapshot.snapshotId).toBe("other-copy");
    expect(copy.snapshot.shop.slug).toBe(anOfflineManifestEnvelope().snapshot.shop.slug);
    expect([copy.events, copy.checklistEvents, copy.arrivalEvents]).toEqual([[], [], []]);
    expect(aShop({ slug: "blue-mantis" }).slug).toBe("blue-mantis");
  });

  it("stamp an order the way the table's lifecycle checks ask, in every status", () => {
    for (const status of [
      "open",
      "paid",
      "void",
      "uncollectible",
      "partly_refunded",
      "refunded",
    ] as const) {
      const order = anOrder({ status });
      expect(order.voidedAt !== null).toBe(status === "void");
      expect(order.paidAt !== null).toBe(["paid", "partly_refunded", "refunded"].includes(status));
      expect(order.refundedAt !== null).toBe(["partly_refunded", "refunded"].includes(status));
      if (status === "refunded")
        expect([order.amountPaidCents, order.refundedCents > 0]).toEqual([0, true]);
      if (status === "partly_refunded") {
        expect(order.amountPaidCents > 0 && order.refundedCents > 0).toBe(true);
      }
      expect(order.amountPaidCents + order.refundedCents).toBeLessThanOrEqual(order.totalCents);
      expect(order.tipCents).toBeLessThanOrEqual(order.amountPaidCents);
      expect(
        [order.stripeAccountId, order.stripeCustomerId, order.stripeInvoiceId].every(Boolean),
      ).toBe(true);
    }
  });

  it("tie a seat's payment row to its booking and trip, and an order's trip to a seat", () => {
    const row = aProfileBookingPayment({ booking: { id: "b-7", tripId: "trip-7" } });
    expect([row.payment.bookingId, row.trip.id]).toEqual(["b-7", "trip-7"]);
    expect(row.payment.shopId).toBe(row.booking.shopId);
    expect(aProfileBookingPayment({ payment: { status: "paid" } }).payment.method).toBe("cash");
    expect(aBookingPayment().manualHeldCents).toBeLessThanOrEqual(
      aBookingPayment().amountCents ?? 0,
    );
    expect(aProfileOrder().trip).toBeNull();
    expect(aProfileOrder({ order: { bookingId: "b-7" }, trip: { id: "trip-7" } }).trip?.id).toBe(
      "trip-7",
    );
  });

  it("build a signed release that runs a year from its signature, its mark dated with it", () => {
    const signedAt = new Date("2026-07-01T12:00:00Z");
    const waiver = aSignedWaiver({ signedAt });
    expect(waiver.expiresAt.getTime() - signedAt.getTime()).toBe(WAIVER_SIGNATURE_VALIDITY_MS);
    expect(waiver.medical?.at).toEqual(signedAt);
    expect(waiver.runsOutBeforeTrip).toBe(false);
  });
});
