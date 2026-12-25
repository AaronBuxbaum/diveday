import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { bookings, courses } from "@/db/schema";
import { createTrip, listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertCard, insertTrip, insertTripAssignment } from "@/test/rows";
import { courseCertifiesOnTrip, issueShopCard, studentOnSeat } from "./shop-issued";

const ctx = fileScopedShopContext();

async function student(email: string) {
  const { db, shop } = ctx;
  const instructor = (await listStaff(db, shop.id)).find((entry) =>
    entry.roles.includes("instructor"),
  );
  const [course] = await db
    .select()
    .from(courses)
    .where(and(eq(courses.shopId, shop.id), eq(courses.title, "Open Water Diver")));
  if (!instructor || !course) throw new Error("seeded fixture missing");
  const startsAt = nowDate();
  const trip = await createTrip(db, {
    shopId: shop.id,
    courseId: course.id,
    title: "Shop-issued session",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
    capacity: 8,
    plannedDives: 2,
  });
  if (!trip) throw new Error("failed to create course trip");
  await insertTripAssignment(db, {
    shopId: shop.id,
    tripId: trip.id,
    personId: instructor.person.id,
  });
  const party = await createBookingParty(db, [
    { actor: "staff", shopId: shop.id, tripId: trip.id, fullName: "Iris Student", email },
  ]);
  const personId = party.ok ? party.bookings[0]?.personId : undefined;
  if (!personId) throw new Error("booking failed");
  const issue = {
    shopId: shop.id,
    personId,
    tripId: trip.id,
    issuedByPersonId: instructor.person.id,
  };
  const onFile = { shopId: shop.id, personId, agency: "padi" } as const;
  return { db, issue, onFile };
}

describe("a shop's class issues over a card for something else", () => {
  it("issues a level the diver does not hold beside the one they do", async () => {
    const { db, issue, onFile } = await student("iris-level@example.com");
    await insertCard(db, {
      ...onFile,
      kind: "level",
      level: "open_water",
      identifier: "IRIS-OW",
      status: "verified",
      reviewedAt: nowDate(),
      reviewedByPersonId: issue.issuedByPersonId,
    });

    const issued = await issueShopCard(db, { ...issue, kind: "level", level: "rescue" });
    expect(issued).toMatchObject({ level: "rescue", status: "verified" });
  });

  it("issues a level over a claim for it that nobody has reviewed", async () => {
    const { db, issue, onFile } = await student("iris-pending@example.com");
    await insertCard(db, { ...onFile, kind: "level", level: "rescue", identifier: "IRIS-CLAIM" });

    const issued = await issueShopCard(db, { ...issue, kind: "level", level: "rescue" });
    expect(issued).toMatchObject({ level: "rescue", status: "verified" });
  });

  it("issues a specialty the diver does not hold beside the one they do", async () => {
    const { db, issue, onFile } = await student("iris-specialty@example.com");
    await insertCard(db, {
      ...onFile,
      kind: "specialty",
      specialty: "wreck",
      identifier: "IRIS-W",
    });

    const issued = await issueShopCard(db, { ...issue, kind: "specialty", specialty: "deep" });
    expect(issued).toMatchObject({ specialty: "deep", status: "pending" });
  });
});

describe("what a course session can certify", () => {
  const OTHER = "00000000-0000-4000-8000-000000000001";

  it("knows a certifying course from an intro one", async () => {
    const { db, issue } = await student("iris-certifies@example.com");
    const certifies = () => courseCertifiesOnTrip(db, issue.shopId, issue.tripId);
    expect(await certifies()).toBe("certifies");
    await db.update(courses).set({ isIntroCourse: true }).where(eq(courses.shopId, issue.shopId));
    expect(await certifies()).toBe("not_a_certifying_course");
  });

  it("does not know a trip that teaches nothing, is elsewhere or is no trip", async () => {
    const { db, issue } = await student("iris-unknown@example.com");
    const plain = await insertTrip(db, issue.shopId);
    expect(await courseCertifiesOnTrip(db, issue.shopId, plain.id)).toBe("unknown");
    expect(await courseCertifiesOnTrip(db, OTHER, issue.tripId)).toBe("unknown");
    expect(await courseCertifiesOnTrip(db, issue.shopId, "not-a-trip")).toBe("unknown");
  });
});

describe("the student on a seat", () => {
  it("is the person booked on it, and nobody once it is cancelled", async () => {
    const { db, issue } = await student("iris-seat@example.com");
    const [seat] = await db.select().from(bookings).where(eq(bookings.personId, issue.personId));
    if (!seat) throw new Error("the student has no seat");
    const ask = { shopId: issue.shopId, tripId: issue.tripId, bookingId: seat.id };
    expect(await studentOnSeat(db, ask)).toBe(issue.personId);
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, seat.id));
    expect(await studentOnSeat(db, ask)).toBeNull();
    for (const bad of [{ shopId: "x" }, { tripId: "x" }, { bookingId: "x" }])
      expect(await studentOnSeat(db, { ...ask, ...bad })).toBeNull();
  });
});
