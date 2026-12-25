import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, cards, courses, peopleWithRemoved } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  insertBooking,
  insertCard,
  insertCourse,
  insertPerson,
  insertShop,
  insertStaff,
  insertTrip,
} from "@/test/rows";
import { holdsVerifiedLevel, issueShopCard, studentOnSeat } from "./shop-issued";

const ctx = fileScopedShopContext();

async function session(agency = "PADI") {
  const { db } = ctx;
  const shop = await insertShop(db);
  const course = await insertCourse(db, { shopId: shop.id, agency });
  const trip = await insertTrip(db, shop.id, { courseId: course.id });
  const teacher = await insertStaff(db, shop.id, ["instructor"]);
  const student = await insertPerson(db, shop.id);
  const seat = await insertBooking(db, { shopId: shop.id, tripId: trip.id, personId: student.id });
  const issue = {
    shopId: shop.id,
    personId: student.id,
    tripId: trip.id,
    issuedByPersonId: teacher.id,
  };
  const level = (over: Partial<typeof issue> = {}) =>
    issueShopCard(db, { ...issue, kind: "level", level: "open_water", ...over });
  const seated = () => studentOnSeat(db, { shopId: shop.id, tripId: trip.id, bookingId: seat.id });
  const setSeat = (over: Partial<typeof bookings.$inferInsert>) =>
    db.update(bookings).set(over).where(eq(bookings.id, seat.id));
  const onFile = () => db.select().from(cards).where(eq(cards.personId, student.id));
  return { db, shop, course, trip, teacher, student, seat, issue, level, seated, setSeat, onFile };
}

describe("a card this shop issues", () => {
  it("names the course, who taught it and when, and only a level counts as reviewed", async () => {
    const { db, issue, level, trip, teacher, onFile } = await session();
    const before = nowDate();
    await level();
    await issueShopCard(db, { ...issue, kind: "nitrox" });
    const issued = {
      agency: "padi",
      identifier: null,
      issuedFromTripId: trip.id,
      issuedByPersonId: teacher.id,
      issuedByShopAt: expect.any(Date),
    };
    const held = await onFile();
    const reviewed = held.find((card) => card.kind === "level");
    expect(reviewed).toMatchObject({
      ...issued,
      status: "verified",
      reviewedByPersonId: teacher.id,
      reviewedAt: reviewed?.issuedByShopAt,
    });
    expect(reviewed?.issuedByShopAt?.getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(held.find((card) => card.kind === "nitrox")).toMatchObject({
      ...issued,
      status: "pending",
      reviewedByPersonId: null,
      reviewedAt: null,
    });
  });

  it.each([
    [" SSI ", "ssi"],
    ["SEI", "other"],
    ["", "other"],
  ] as const)("reads a course agency typed as %j as %s", async (typed, agency) => {
    const { level } = await session(typed);
    expect(await level()).toMatchObject({ agency });
  });

  it("is issued once, to the student, and never for another diver's card or another shop's", async () => {
    const { db, shop, student, teacher, level, onFile } = await session();
    const elsewhere = await insertShop(db);
    const friend = await insertPerson(db, shop.id);
    const stranger = await insertPerson(db, elsewhere.id);
    const theirTeacher = await insertStaff(db, elsewhere.id, ["instructor"]);
    const verified = { kind: "level", level: "open_water", status: "verified" } as const;
    const by = (person: { id: string }) => ({
      reviewedAt: nowDate(),
      reviewedByPersonId: person.id,
    });
    await insertCard(db, { shopId: shop.id, personId: friend.id, ...verified, ...by(teacher) });
    await insertCard(db, {
      shopId: elsewhere.id,
      personId: stranger.id,
      ...verified,
      ...by(theirTeacher),
    });
    const holds = (personId = student.id, shopId = shop.id) =>
      holdsVerifiedLevel(db, shopId, personId, "open_water");
    expect(await holds()).toBe(false);
    expect(await holds(friend.id)).toBe(true);
    expect(await holds(stranger.id)).toBe(false);
    expect(await level()).not.toBeNull();
    expect(await level()).toBeNull();
    expect(await onFile()).toHaveLength(1);
    expect(await holds()).toBe(true);
    expect(await holdsVerifiedLevel(db, shop.id, student.id, "rescue")).toBe(false);
    await db
      .update(cards)
      .set({ status: "pending", reviewedAt: null, reviewedByPersonId: null })
      .where(eq(cards.personId, student.id));
    expect(await holds()).toBe(false);
  });
});

it("issues a specialty and a nitrox card once each, though neither is reviewed yet", async () => {
  const { db, issue, onFile } = await session();
  const deep = () => issueShopCard(db, { ...issue, kind: "specialty", specialty: "deep" });
  const nitrox = () => issueShopCard(db, { ...issue, kind: "nitrox" });
  for (const again of [deep, nitrox]) {
    expect(await again()).toMatchObject({ status: "pending" });
    expect(await again()).toBeNull();
  }
  expect(await onFile()).toHaveLength(2);
});

describe("who a class may certify", () => {
  it.each([
    ["a rider", { participantType: "rider" }],
    ["a snorkeler", { participantType: "snorkeler" }],
    ["a cancelled seat", { status: "cancelled" }],
    ["somebody whose identity is still held", { identityUnconfirmedAt: new Date(0) }],
  ] as const)("refuses %s, on the roster and at the write", async (_, over) => {
    const { level, seated, setSeat, student, onFile } = await session();
    expect(await seated()).toBe(student.id);
    await setSeat(over);
    expect(await seated()).toBeNull();
    expect(await level()).toBeNull();
    expect(await onFile()).toEqual([]);
  });

  it("refuses a seat on another boat, and anything of another shop's", async () => {
    const a = await session();
    const b = await session();
    const next = await insertTrip(a.db, a.shop.id, { courseId: a.course.id });
    expect(await a.level({ tripId: next.id })).toBeNull();
    expect(await a.level({ tripId: b.trip.id })).toBeNull();
    expect(await a.level({ personId: b.student.id })).toBeNull();
    expect(await a.level({ issuedByPersonId: b.teacher.id })).toBeNull();
    expect(await a.level({ shopId: b.shop.id, issuedByPersonId: b.teacher.id })).toBeNull();
    const ask = { shopId: a.shop.id, tripId: a.trip.id, bookingId: a.seat.id };
    expect(await studentOnSeat(a.db, { ...ask, tripId: next.id })).toBeNull();
    expect(await studentOnSeat(a.db, { ...ask, shopId: b.shop.id })).toBeNull();
    expect(await studentOnSeat(a.db, { ...ask, bookingId: b.seat.id })).toBeNull();
    expect(await a.onFile()).toEqual([]);
    expect(await b.onFile()).toEqual([]);
  });

  it("gives an intro course no level card", async () => {
    const { db, course, level, onFile } = await session();
    await db
      .update(courses)
      .set({ isIntroCourse: true })
      .where(and(eq(courses.id, course.id), eq(courses.shopId, course.shopId)));
    expect(await level()).toBeNull();
    expect(await onFile()).toEqual([]);
  });

  it("certifies a student whose person record was removed but who still holds the seat", async () => {
    const { db, student, level } = await session();
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, student.id));
    expect(await level()).toMatchObject({ status: "verified" });
  });
});
