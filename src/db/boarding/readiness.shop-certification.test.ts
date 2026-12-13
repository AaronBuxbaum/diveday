import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking, createBookingParty } from "@/db/bookings/bookings";
import { reviewNitroxCertification } from "@/db/gear/nitrox";
import { cards, courses, tripAssignments } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  issueShopCertification,
  issueShopNitroxCertification,
  issueShopSpecialtyCertification,
  reviewSpecialtyCertification,
} from "./readiness";

const ctx = fileScopedShopContext();

/**
 * The one path from "this shop taught and ran this course" to a
 * level card (`cards`, kind = level) this shop's own booking gate reads — a per-student tap
 * on a course session's own roster, never automatic.
 */
describe("issueShopCertification (issue #717)", () => {
  async function courseSessionWithBooking() {
    const { db, shop } = ctx;
    const [course] = await db
      .select()
      .from(courses)
      .where(and(eq(courses.shopId, shop.id), eq(courses.title, "Open Water Diver")));
    if (!course) throw new Error("seeded course missing");
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded fixture missing an instructor");
    const startsAt = nowDate();
    const trip = await createTrip(db, {
      shopId: shop.id,
      courseId: course.id,
      title: "Certification test session",
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
      capacity: 8,
      plannedDives: 2,
    });
    if (!trip) throw new Error("failed to create course trip");
    // The booking gate refuses course_unstaffed with no instructor rostered —
    // orthogonal to what this describe block is testing, so roster one first.
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: trip.id, personId: instructor.person.id });
    const party = await createBookingParty(db, [
      {
        actor: "staff" as const,
        shopId: shop.id,
        tripId: trip.id,
        fullName: "Certification Test Diver",
        email: "cert-test-diver@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    const [seat] = party.bookings;
    if (!seat) throw new Error("booking party returned no seat");
    return {
      db,
      shop,
      trip,
      instructorId: instructor.person.id,
      personId: seat.personId,
    };
  }

  it("certifies a booked diver, verified immediately with no card number", async () => {
    const { db, shop, trip, instructorId, personId } = await courseSessionWithBooking();

    const certification = await issueShopCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      level: "open_water",
      issuedByPersonId: instructorId,
    });

    expect(certification?.status).toBe("verified");
    expect(certification?.identifier).toBeNull();
    expect(certification?.level).toBe("open_water");
    expect(certification?.issuedByShopAt).not.toBeNull();
    expect(certification?.issuedFromTripId).toBe(trip.id);
    expect(certification?.issuedByPersonId).toBe(instructorId);
    // The instructor's own tap is the review (see the column's own doc
    // comment) — so "Certified by {name} on {date}" reads true, not blank.
    expect(certification?.reviewedByPersonId).toBe(instructorId);
    expect(certification?.reviewedAt).not.toBeNull();
  });

  it("takes the course's own agency, mapped through the enum, not left as free text", async () => {
    const { db, shop, trip, instructorId, personId } = await courseSessionWithBooking();
    // The seed's own courses are typed lowercase "padi" already; prove the
    // mapping survives a shop's messier spelling too.
    await db
      .update(courses)
      .set({ agency: " PADI " })
      .where(eq(courses.id, trip.courseId ?? ""));

    const certification = await issueShopCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      level: "open_water",
      issuedByPersonId: instructorId,
    });

    expect(certification?.agency).toBe("padi");
  });

  it("refuses a person who isn't actually booked on this session", async () => {
    const { db, shop, trip, instructorId } = await courseSessionWithBooking();
    const staff = await listStaff(db, shop.id);
    const someoneElse = staff.find((entry) => entry.person.id !== instructorId);
    if (!someoneElse) throw new Error("seeded fixture needs a second person");

    const certification = await issueShopCertification(db, {
      shopId: shop.id,
      personId: someoneElse.person.id,
      tripId: trip.id,
      level: "open_water",
      issuedByPersonId: instructorId,
    });

    expect(certification).toBeNull();
  });

  it("refuses a fun dive — this trip carries no course", async () => {
    const { db, shop } = ctx;
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded fixture missing an instructor");
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const now = nowDate();
    const funDive = trips.find(
      (trip) =>
        !trip.course &&
        trip.capacity - trip.booked > 0 &&
        trip.startsAt.getTime() + 60 * 60 * 1000 > now.getTime(),
    );
    if (!funDive) throw new Error("seeded fixture missing an open fun dive");
    const party = await createBookingParty(db, [
      {
        actor: "staff" as const,
        shopId: shop.id,
        tripId: funDive.id,
        fullName: "Fun Dive Diver",
        email: "fun-dive-diver@example.com",
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    const [seat] = party.bookings;
    if (!seat) throw new Error("booking party returned no seat");

    const certification = await issueShopCertification(db, {
      shopId: shop.id,
      personId: seat.personId,
      tripId: funDive.id,
      level: "open_water",
      issuedByPersonId: instructor.person.id,
    });

    expect(certification).toBeNull();
  });

  it("refuses when the issuer isn't a live staff member of this shop", async () => {
    const { db, shop, trip, personId } = await courseSessionWithBooking();

    const certification = await issueShopCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      level: "open_water",
      issuedByPersonId: personId, // the diver, not staff
    });

    expect(certification).toBeNull();
  });

  it("refuses a repeat tap at a level the diver already holds, verified", async () => {
    const { db, shop, trip, instructorId, personId } = await courseSessionWithBooking();
    const first = await issueShopCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      level: "open_water",
      issuedByPersonId: instructorId,
    });
    expect(first).not.toBeNull();

    const second = await issueShopCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      level: "open_water",
      issuedByPersonId: instructorId,
    });

    expect(second).toBeNull();
    const rows = await db
      .select()
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.shopId, shop.id), eq(cards.personId, personId)));
    expect(rows).toHaveLength(1);
  });

  it("clears the shop's own booking gate for the diver's next-level course", async () => {
    const { db, shop, trip, instructorId, personId } = await courseSessionWithBooking();
    await issueShopCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      level: "open_water",
      issuedByPersonId: instructorId,
    });
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const advanced = trips.find(
      (candidate) => candidate.course?.minimumCertificationLevel === "open_water",
    );
    if (!advanced) throw new Error("seeded fixture missing an Advanced Open Water session");

    const booked = await createBooking(db, {
      actor: "staff",
      shopId: shop.id,
      tripId: advanced.id,
      fullName: "Certification Test Diver",
      email: "cert-test-diver@example.com",
    });

    expect(booked.ok).toBe(true);
  });
});

/**
 * **A shop-issued specialty or nitrox card is attested, not verified** (ADR
 * 20260827-shop-issued-specialty-cards-are-attested).
 *
 * The level card's twin above lands `verified` on the instructor's tap. These
 * land `pending` and clear nothing, and the difference is the whole decision:
 * this table's own precedent holds even an *imported* row back from clearing
 * its gate until a staffer confirms it by hand, and a wrong nitrox fill is the
 * highest-consequence failure in this app.
 */
describe("issueShopSpecialtyCertification / issueShopNitroxCertification (issue #975)", () => {
  async function courseSessionWithBooking(title: string) {
    const { db, shop } = ctx;
    const [course] = await db
      .select()
      .from(courses)
      .where(and(eq(courses.shopId, shop.id), eq(courses.title, "Open Water Diver")));
    if (!course) throw new Error("seeded course missing");
    const staff = await listStaff(db, shop.id);
    const instructor = staff.find((entry) => entry.roles.includes("instructor"));
    if (!instructor) throw new Error("seeded fixture missing an instructor");
    const startsAt = nowDate();
    const trip = await createTrip(db, {
      shopId: shop.id,
      courseId: course.id,
      title,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
      capacity: 8,
      plannedDives: 2,
    });
    if (!trip) throw new Error("failed to create course trip");
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: trip.id, personId: instructor.person.id });
    const party = await createBookingParty(db, [
      {
        actor: "staff" as const,
        shopId: shop.id,
        tripId: trip.id,
        fullName: `Specialty Test Diver ${title}`,
        email: `specialty-${encodeURIComponent(title)}@example.com`,
      },
    ]);
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    const [seat] = party.bookings;
    if (!seat) throw new Error("booking party returned no seat");
    return { db, shop, trip, instructorId: instructor.person.id, personId: seat.personId };
  }

  it("records a specialty pending, with provenance and no review stamp", async () => {
    const { db, shop, trip, instructorId, personId } =
      await courseSessionWithBooking("Deep session");

    const card = await issueShopSpecialtyCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      specialty: "deep",
      issuedByPersonId: instructorId,
    });

    // The line this whole feature turns on.
    expect(card?.status).toBe("pending");
    expect(card?.identifier).toBeNull();
    expect(card?.specialty).toBe("deep");
    expect(card?.issuedByShopAt).not.toBeNull();
    expect(card?.issuedFromTripId).toBe(trip.id);
    expect(card?.issuedByPersonId).toBe(instructorId);
    // Nobody has reviewed it, so nothing may claim somebody did — those two
    // columns are what "Confirmed by {name} on {date}" reads from.
    expect(card?.reviewedAt).toBeNull();
    expect(card?.reviewedByPersonId).toBeNull();
  });

  it("records nitrox pending, so it authorizes no fill", async () => {
    const { db, shop, trip, instructorId, personId } =
      await courseSessionWithBooking("Nitrox session");

    const card = await issueShopNitroxCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      issuedByPersonId: instructorId,
    });

    expect(card?.status).toBe("pending");
    expect(card?.identifier).toBeNull();
    expect(card?.reviewedAt).toBeNull();
  });

  it("refuses to confirm either one without a card sighting", async () => {
    // The point of landing `pending`: the tap that would open the gate demands
    // the agency and the number off the physical card, exactly as an unsighted
    // self-declaration's confirm does.
    const { db, shop, trip, instructorId, personId } =
      await courseSessionWithBooking("Wreck session");
    const specialty = await issueShopSpecialtyCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      specialty: "wreck",
      issuedByPersonId: instructorId,
    });
    const nitrox = await issueShopNitroxCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      issuedByPersonId: instructorId,
    });
    if (!specialty || !nitrox) throw new Error("expected both cards to be issued");

    expect(
      await reviewSpecialtyCertification(db, {
        shopId: shop.id,
        certificationId: specialty.id,
        status: "verified",
        reviewedByPersonId: instructorId,
      }),
    ).toEqual({ ok: false, reason: "card_sighting_required" });
    expect(
      await reviewNitroxCertification(db, {
        shopId: shop.id,
        certificationId: nitrox.id,
        status: "verified",
        reviewedByPersonId: instructorId,
      }),
    ).toEqual({ ok: false, reason: "card_sighting_required" });
  });

  it("verifies once a staffer reads the card, writing the number they saw", async () => {
    const { db, shop, trip, instructorId, personId } =
      await courseSessionWithBooking("Night session");
    const card = await issueShopSpecialtyCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      specialty: "night",
      issuedByPersonId: instructorId,
    });
    if (!card) throw new Error("expected a card");

    const reviewed = await reviewSpecialtyCertification(db, {
      shopId: shop.id,
      certificationId: card.id,
      status: "verified",
      reviewedByPersonId: instructorId,
      sighting: { agency: "padi", identifier: "PA-NIGHT-1" },
    });

    expect(reviewed.ok).toBe(true);
    if (!reviewed.ok) return;
    expect(reviewed.certification.status).toBe("verified");
    expect(reviewed.certification.identifier).toBe("PA-NIGHT-1");
    // The provenance survives the confirm: this card is still one this shop
    // issued, and the record of who taught it does not get overwritten by who
    // read it.
    expect(reviewed.certification.issuedByShopAt).not.toBeNull();
    expect(reviewed.certification.issuedFromTripId).toBe(trip.id);
  });

  it("refuses a second card for a specialty the diver already holds", async () => {
    // A numberless row is invisible to the unique index (nulls never collide),
    // so nothing else would stop a second tap minting a second live row and
    // giving a staffer two identical things to confirm.
    const { db, shop, trip, instructorId, personId } =
      await courseSessionWithBooking("Drysuit session");
    const first = await issueShopSpecialtyCertification(db, {
      shopId: shop.id,
      personId,
      tripId: trip.id,
      specialty: "drysuit",
      issuedByPersonId: instructorId,
    });
    expect(first).not.toBeNull();
    expect(
      await issueShopSpecialtyCertification(db, {
        shopId: shop.id,
        personId,
        tripId: trip.id,
        specialty: "drysuit",
        issuedByPersonId: instructorId,
      }),
    ).toBeNull();
  });
});
