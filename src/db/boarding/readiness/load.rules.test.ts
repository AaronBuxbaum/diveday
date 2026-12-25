import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bookings,
  type cards,
  diveSites,
  peopleWithRemoved,
  tripDives,
  tripRequirements,
  tripsWithDeleted,
  waiverTemplates,
} from "@/db/schema";
import { firstRow } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  insertBooking,
  insertCard,
  insertCourse,
  insertDiveSite,
  insertPerson,
  insertShop,
  insertStaff,
  insertTrip,
  insertWaiverRecord,
  sealAsImportedWaiver,
} from "@/test/rows";
import {
  getBookingReadiness,
  getBookingReadinessDetail,
  getBookingsReadiness,
  listTripReadiness,
  listTripsReadiness,
} from "./load";

const ctx = fileScopedShopContext();

async function scene(startsAt = new Date("2027-06-12T14:00:00Z"), timezone = "UTC") {
  const { db } = ctx;
  const shop = await insertShop(db, { depthUnit: "meters", timezone });
  const trip = await insertTrip(db, shop.id, { startsAt });
  const staff = await insertStaff(db, shop.id, ["owner"]);
  const site = await insertDiveSite(db, { shopId: shop.id, maxDepthMeters: 30 });
  await db.insert(tripDives).values({ tripId: trip.id, diveNumber: 1, diveSiteId: site.id });
  const diver = async (dateOfBirth = "1985-04-02") => {
    const person = await insertPerson(db, shop.id, { dateOfBirth });
    const seat = await insertBooking(db, {
      shopId: shop.id,
      tripId: trip.id,
      personId: person.id,
    });
    return { person, seat };
  };
  const verified = (personId: string, over: Partial<typeof cards.$inferInsert> = {}) =>
    insertCard(db, {
      shopId: shop.id,
      personId,
      agency: "ssi",
      juniorStatus: "full",
      juniorStatusVerifiedAt: nowDate(),
      juniorStatusVerifiedByPersonId: staff.id,
      status: "verified",
      reviewedAt: nowDate(),
      reviewedByPersonId: staff.id,
      ...over,
    });
  const ask = (minimumCertificationLevel: "open_water" | "advanced_open_water" | null) =>
    db
      .insert(tripRequirements)
      .values({
        shopId: shop.id,
        tripId: trip.id,
        requiresWaiver: false,
        minimumCertificationLevel,
      })
      .onConflictDoUpdate({
        target: tripRequirements.tripId,
        set: { minimumCertificationLevel },
      });
  const depth = (maxDepthMeters: number | null) =>
    db.update(diveSites).set({ maxDepthMeters }).where(eq(diveSites.id, site.id));
  const said = async (seatId: string) => {
    const row = (await listTripReadiness(db, shop.id, trip.id)).find(
      (entry) => entry.booking.id === seatId,
    );
    return {
      blockers: row?.readiness.blockers.map(({ code }) => code) ?? [],
      advisories: row?.advisories.map(({ code }) => code) ?? [],
    };
  };
  return { db, shop, trip, diver, verified, ask, depth, said };
}

describe("a site too deep for the diver", () => {
  it("is said to a diver whose card is also too low for the trip", async () => {
    const { diver, verified, ask, depth, said } = await scene();
    const { person, seat } = await diver();
    await verified(person.id);
    await ask("advanced_open_water");
    expect(await said(seat.id)).toEqual({
      blockers: ["certification_insufficient"],
      advisories: ["depth_exceeds_ceiling"],
    });
    await depth(18);
    expect((await said(seat.id)).advisories).toEqual([]);
    await depth(null);
    expect((await said(seat.id)).advisories).toEqual([]);
  });

  it("is said to a diver with no card only where the missing card is not already the blocker", async () => {
    const { diver, ask, said } = await scene();
    const { seat } = await diver();
    await ask(null);
    expect(await said(seat.id)).toEqual({ blockers: [], advisories: ["depth_exceeds_ceiling"] });
    await ask("open_water");
    expect((await said(seat.id)).advisories).toEqual([]);
  });

  it("measures a young diver's age on the shop's own day of the dive", async () => {
    const { diver, verified, ask, depth, said } = await scene(
      new Date("2027-06-13T00:30:00Z"),
      "America/Cancun",
    );
    await ask(null);
    await depth(18);
    const turning = await diver("2015-06-12");
    const dayAfter = await diver("2015-06-13");
    await verified(turning.person.id);
    await verified(dayAfter.person.id);
    expect((await said(turning.seat.id)).advisories).not.toContain("depth_exceeds_ceiling");
    expect((await said(dayAfter.seat.id)).advisories).toContain("depth_exceeds_ceiling");
  });
});

describe("asking after seats by name", () => {
  it("answers for the seats asked, on any of the shop's boats, and for no others", async () => {
    const { db, shop, diver, ask } = await scene();
    await ask("open_water");
    const first = await diver();
    const second = await diver();
    const cancelled = await diver();
    await db
      .update(bookings)
      .set({ status: "cancelled" })
      .where(eq(bookings.id, cancelled.seat.id));
    const later = await insertTrip(db, shop.id);
    const there = await insertBooking(db, {
      shopId: shop.id,
      tripId: later.id,
      personId: first.person.id,
    });
    const asked = await getBookingsReadiness(db, shop.id, [
      first.seat.id,
      cancelled.seat.id,
      there.id,
    ]);
    expect([...asked.keys()].sort()).toEqual([first.seat.id, there.id].sort());
    expect(asked.get(first.seat.id)).toEqual(await getBookingReadiness(db, shop.id, first.seat.id));
    expect(asked.get(first.seat.id)?.status).toBe("blocked");
    expect([...(await getBookingsReadiness(db, shop.id, [second.seat.id])).keys()]).toEqual([
      second.seat.id,
    ]);
    const other = await insertShop(db);
    expect(await getBookingsReadiness(db, other.id, [second.seat.id])).toEqual(new Map());
    expect(await getBookingsReadiness(db, shop.id, [])).toEqual(new Map());
    expect(await listTripsReadiness(db, shop.id, [])).toEqual([]);
  });

  it("gives a diver's own page the trip, and says a cancelled seat cannot board", async () => {
    const { db, shop, trip, diver, ask } = await scene();
    await ask("open_water");
    const { seat } = await diver();
    const detail = () => getBookingReadinessDetail(db, shop.id, seat.id);
    const page = {
      shop: { name: shop.name, timezone: shop.timezone },
      trip: { id: trip.id, title: trip.title, startsAt: trip.startsAt, endsAt: trip.endsAt },
      requirement: { minimumCertificationLevel: "open_water" },
      statedFree: false,
      trainingNoCardAsked: false,
      paidOnlyExtras: false,
    };
    const live = await detail();
    expect(live).toMatchObject(page);
    expect(live?.readiness).toEqual(await getBookingReadiness(db, shop.id, seat.id));
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, seat.id));
    const cancelled = await detail();
    expect(cancelled).toMatchObject({ ...page, siteRequirement: null });
    expect(cancelled?.readiness.status).toBe("blocked");
    const other = await insertShop(db);
    expect(await getBookingReadinessDetail(db, other.id, seat.id)).toBeNull();
    expect(await getBookingReadinessDetail(db, shop.id, crypto.randomUUID())).toBeNull();
  });
});

it("holds a seat whose person is not yet confirmed, and lets it go once they are", async () => {
  const { db, diver, verified, ask, said } = await scene();
  await ask(null);
  const { person, seat } = await diver();
  await verified(person.id);
  const held = (identityUnconfirmedAt: Date | null) =>
    db.update(bookings).set({ identityUnconfirmedAt }).where(eq(bookings.id, seat.id));
  await held(nowDate());
  expect((await said(seat.id)).blockers).toContain("identity_unconfirmed");
  await held(null);
  expect((await said(seat.id)).blockers).toEqual([]);
});

it("calls a seat free only where the shop priced a rider or a snorkeler at nothing", async () => {
  const { db, shop, trip, diver } = await scene();
  const { seat } = await diver();
  const free = async (
    participantType: "diver" | "rider" | "snorkeler",
    prices: Partial<typeof tripsWithDeleted.$inferInsert>,
  ) => {
    await db
      .update(tripsWithDeleted)
      .set({ priceCents: 9_000, riderPriceCents: null, snorkelerPriceCents: null, ...prices })
      .where(eq(tripsWithDeleted.id, trip.id));
    await db.update(bookings).set({ participantType }).where(eq(bookings.id, seat.id));
    const [row] = await listTripReadiness(db, shop.id, trip.id);
    return row?.statedFree;
  };
  expect(await free("rider", { riderPriceCents: 0 })).toBe(true);
  expect(await free("snorkeler", { snorkelerPriceCents: 0 })).toBe(true);
  expect(await free("rider", { riderPriceCents: 1 })).toBe(false);
  expect(await free("rider", {})).toBe(false);
  expect(await free("snorkeler", { riderPriceCents: 0 })).toBe(false);
  expect(await free("diver", { priceCents: 0 })).toBe(false);
});

it("wants a guardian beside a signature the booker says is a minor's, on this seat or another", async () => {
  const { db, shop, trip, diver, ask } = await scene();
  await ask(null);
  await db
    .update(tripRequirements)
    .set({ requiresWaiver: true })
    .where(eq(tripRequirements.tripId, trip.id));
  const { person, seat } = await diver();
  await db
    .update(peopleWithRemoved)
    .set({ dateOfBirth: null })
    .where(eq(peopleWithRemoved.id, person.id));
  const template = firstRow(
    await db
      .insert(waiverTemplates)
      .values({ shopId: shop.id, title: "Release", body: "Text", version: 1 })
      .returning(),
    "the release",
  );
  const signedAt = nowDate();
  const record = await insertWaiverRecord(db, {
    shopId: shop.id,
    personId: person.id,
    bookingId: seat.id,
    templateId: template.id,
    templateVersion: template.version,
    templateGeneration: template.materialGeneration,
    status: "completed",
    signedAt,
    consentedAt: signedAt,
    signatureMethod: "imported_attested",
    completedAt: signedAt,
  });
  await sealAsImportedWaiver(db, record.id, { importedFromLabel: "Paper" });
  const standing = async () => {
    const [row] = await listTripReadiness(db, shop.id, trip.id);
    const blocked = row?.readiness.blockers.some(
      ({ code }) => code === "guardian_signature_missing",
    );
    return [row?.seatWaiver.standing, blocked];
  };
  expect(await standing()).toEqual(["signed", false]);
  const declare = (seatId: string, minorDeclaredAt: Date | null) =>
    db.update(bookings).set({ minorDeclaredAt }).where(eq(bookings.id, seatId));
  await declare(seat.id, nowDate());
  expect(await standing()).toEqual(["guardian_missing", true]);
  await declare(seat.id, null);
  const later = await insertTrip(db, shop.id, { startsAt: new Date("2027-07-12T14:00:00Z") });
  const other = await insertBooking(db, {
    shopId: shop.id,
    tripId: later.id,
    personId: person.id,
  });
  await declare(other.id, nowDate());
  expect(await standing()).toEqual(["guardian_missing", true]);
});

it("holds a course's diver to its minimum age on the day of the course", async () => {
  const { db, shop, trip, diver, ask, said } = await scene(
    new Date("2027-06-13T00:30:00Z"),
    "America/Cancun",
  );
  await ask(null);
  const course = await insertCourse(db, { shopId: shop.id, minimumAge: 12 });
  await db
    .update(tripsWithDeleted)
    .set({ courseId: course.id })
    .where(eq(tripsWithDeleted.id, trip.id));
  const elevenThatDay = await diver("2015-06-13");
  const twelveThatDay = await diver("2015-06-12");
  expect((await said(elevenThatDay.seat.id)).blockers).toContain("under_minimum_age");
  expect((await said(twelveThatDay.seat.id)).blockers).not.toContain("under_minimum_age");
});
