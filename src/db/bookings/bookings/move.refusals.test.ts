import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { associateDateRequestOfferBooking } from "@/db/bookings/interests";
import { bookings } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { listStaff } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import {
  insertCourse,
  insertInterest,
  insertPerson,
  insertTrip,
  insertTripAssignment,
} from "@/test/rows";
import { cancelBooking } from "./cancel";
import { createBooking } from "./create";
import { moveBooking } from "./move";

const ctx = fileScopedShopContext();

async function seatToMove(options: { session?: boolean } = {}) {
  const { db, shop } = ctx;
  const courseId = options.session
    ? (await insertCourse(db, { shopId: shop.id, title: "Reef Naturalist", isActive: true })).id
    : null;
  const from = await insertTrip(db, shop.id, { courseId, snorkelerPriceCents: 4_000 });
  const to = await insertTrip(db, shop.id, { courseId });
  if (options.session) {
    const teacher = await insertPerson(db, shop.id, { roles: ["instructor"] });
    for (const { id: tripId } of [from, to])
      await insertTripAssignment(db, { shopId: shop.id, tripId, personId: teacher.id });
  }
  const seat = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: from.id,
    participantType: "snorkeler",
    fullName: "Sol Marin",
  });
  if (!seat.ok) throw new Error(`setup seat failed: ${seat.reason}`);
  const move = () =>
    moveBooking(db, {
      shopId: shop.id,
      fromTripId: from.id,
      toTripId: to.id,
      bookingId: seat.bookingId,
    });
  const standsOn = async () =>
    (await db.select().from(bookings).where(eq(bookings.id, seat.bookingId)))[0]?.tripId;
  return { db, shop, from, to, seat, move, standsOn };
}

describe("moveBooking refusals", () => {
  it("does not move a snorkeler to a course session that prices no snorkel seat", async () => {
    const { from, move, standsOn } = await seatToMove({ session: true });
    expect(await move()).toEqual({ ok: false, reason: "target_unavailable" });
    expect(await standsOn()).toBe(from.id);
  });

  it("has no seat to move once it is canceled", async () => {
    const { db, shop, from, seat, move, standsOn } = await seatToMove();
    expect(await cancelBooking(db, shop.id, seat.bookingId)).toMatchObject({ ok: true });
    expect(await move()).toEqual({ ok: false, reason: "not_found" });
    expect(await standsOn()).toBe(from.id);
  });

  it("keeps a seat the crew has already called on the departure that called it", async () => {
    const { db, shop, from, seat, move, standsOn } = await seatToMove();
    const [recorder] = await listStaff(db, shop.id);
    if (!recorder) throw new Error("seeded staff missing");
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: from.id,
      bookingId: seat.bookingId,
      recordedByPersonId: recorder.person.id,
      status: "not_boarded",
      checkpoint: "departure",
      occurredAt: nowDate(),
    });
    expect(await move()).toEqual({ ok: false, reason: "roll_call_started" });
    expect(await standsOn()).toBe(from.id);
  });

  it("stays put when its date request cannot follow it", async () => {
    const { db, shop, from, to, seat, move, standsOn } = await seatToMove();
    const request = await insertInterest(db, {
      shopId: shop.id,
      scope: "date",
      askedBy: "diver",
      interest: "reef dive",
      name: "Sol Marin",
      email: "sol-marin@example.com",
    });
    for (const { id: tripId } of [from, to])
      await insertInterest(db, {
        shopId: shop.id,
        scope: "departure",
        askedBy: "diver",
        tripId,
        parentInterestId: request.id,
        partySize: 1,
        offeredAt: nowDate(),
      });
    expect(
      await associateDateRequestOfferBooking(db, {
        shopId: shop.id,
        tripId: from.id,
        requestId: request.id,
        bookingId: seat.bookingId,
      }),
    ).toBe(true);
    await db.execute(
      sql`create function pg_temp.lose_link() returns trigger language plpgsql as 'begin return null; end'`,
    );
    await db.execute(
      sql`create trigger lose_link before update on date_request_offer_bookings for each row execute function pg_temp.lose_link()`,
    );
    await expect(move()).rejects.toThrow("the locked date request link to follow its seat");
    expect(await standsOn()).toBe(from.id);
  });
});
