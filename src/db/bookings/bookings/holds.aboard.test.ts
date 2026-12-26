// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getTripManifest, recordRollCall } from "@/db/boarding/manifests";
import { createBooking, createBookingParty, expireGroupHolds } from "@/db/bookings/bookings";
import { cancelBooking } from "@/db/bookings/bookings/cancel";
import { moveBooking } from "@/db/bookings/bookings/move";
import { restoreBooking } from "@/db/bookings/bookings/restore";
import { tripRequirements } from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import { createTrip, getTripRoster, getTripWithBooked } from "@/db/trips/trips";
import { checkInBooking } from "@/features/boarding/check-in/store";
import { crewStanding } from "@/features/trips/crew-standing";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertStaff, insertTrip } from "@/test/rows";

const ctx = fileScopedShopContext();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

/** Booked 08:30 yesterday for the 09:00 boat: the hold ends 08:30, the boat is tied up until 09:00. */
async function morning(capacity: number) {
  const { db, shop } = ctx;
  const startsAt = new Date(nowDate().getTime() + DAY + 30 * MIN);
  const trip = await createTrip(db, {
    shopId: shop.id,
    title: "Nine o'clock boat",
    capacity,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 240 * MIN),
  });
  if (!trip) throw new Error("no trip");
  await db
    .update(tripRequirements)
    .set({ minimumCertificationLevel: null, requiresWaiver: false })
    .where(eq(tripRequirements.tripId, trip.id));
  const party = await createBookingParty(
    db,
    ["Ana Lead", "Ben Two"].map((fullName) => ({
      actor: "public" as const,
      shopId: shop.id,
      tripId: trip.id,
      fullName,
    })),
    { holdUntil: new Date(nowDate().getTime() + DAY) },
  );
  if (!party.ok) throw new Error("no party");
  const ids = party.bookings.map((b) => b.bookingId);
  const staff = await insertStaff(db, shop.id, ["divemaster"]);
  const board = async () => {
    for (const bookingId of ids) {
      const mark = await recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId,
        recordedByPersonId: staff.id,
        status: "boarded",
      });
      if (!mark.ok) throw new Error(`mark refused ${mark.reason}`);
    }
  };
  const roster = async () =>
    (await getTripRoster(db, shop.id, trip.id))
      .map((r) => r.booking.id)
      .filter((id) => ids.includes(id));
  return { db, shop, trip, ids, staff, board, roster };
}

describe("a group whose hold ends while the boat is tied up", () => {
  it("MOVE: keeps two divers marked aboard when the desk moves another diver on", async () => {
    const s = await morning(6);
    const from = await insertTrip(s.db, s.shop.id);
    const seat = await createBooking(s.db, {
      actor: "staff",
      shopId: s.shop.id,
      tripId: from.id,
      fullName: "Ivy Mover",
    });
    if (!seat.ok) throw new Error("no seat");
    advanceClock(DAY - 10 * MIN);
    await s.board();
    advanceClock(15 * MIN);
    expect(
      await moveBooking(s.db, {
        shopId: s.shop.id,
        fromTripId: from.id,
        toTripId: s.trip.id,
        bookingId: seat.bookingId,
      }),
    ).toMatchObject({ ok: true });
    expect(await s.roster()).toHaveLength(2);
  });

  it("UNDO: keeps two divers marked aboard when the desk undoes another removal", async () => {
    const s = await morning(6);
    const seat = await createBooking(s.db, {
      actor: "staff",
      shopId: s.shop.id,
      tripId: s.trip.id,
      fullName: "Jon Undone",
    });
    if (!seat.ok) throw new Error("no seat");
    advanceClock(DAY - 10 * MIN);
    await s.board();
    advanceClock(15 * MIN);
    await cancelBooking(s.db, s.shop.id, seat.bookingId);
    expect(await restoreBooking(s.db, s.shop.id, seat.bookingId)).toBe("restored");
    expect(await s.roster()).toHaveLength(2);
  });

  it("SWEEP: keeps two divers marked aboard", async () => {
    const s = await morning(6);
    advanceClock(DAY - 10 * MIN);
    await s.board();
    advanceClock(15 * MIN);
    await expireGroupHolds(s.db);
    expect(await s.roster()).toHaveLength(2);
  });

  it("WALK-UP: keeps two divers marked aboard", async () => {
    const s = await morning(6);
    advanceClock(DAY - 10 * MIN);
    await s.board();
    advanceClock(15 * MIN);
    await createBooking(s.db, {
      actor: "staff",
      shopId: s.shop.id,
      tripId: s.trip.id,
      fullName: "Walk Up",
    });
    expect(await s.roster()).toHaveLength(2);
  });

  it("CHECKED IN: a full boat does not read open over two divers checked in at the counter", async () => {
    const s = await morning(2);
    advanceClock(DAY - 10 * MIN);
    for (const bookingId of s.ids)
      expect(
        await checkInBooking(s.db, {
          shopId: s.shop.id,
          bookingId,
          recordedByPersonId: s.staff.id,
        }),
      ).toMatchObject({ ok: true });
    advanceClock(15 * MIN);
    expect(await getTripWithBooked(s.db, s.shop.id, s.trip.id)).toMatchObject({ booked: 2 });
  });

  it("COUNT: the manifest still counts both, and takes their after-dive mark, after a move at the dock", async () => {
    const s = await morning(6);
    const from = await insertTrip(s.db, s.shop.id);
    const seat = await createBooking(s.db, {
      actor: "staff",
      shopId: s.shop.id,
      tripId: from.id,
      fullName: "Ivy Mover",
    });
    if (!seat.ok) throw new Error("no seat");
    advanceClock(DAY - 10 * MIN);
    await s.board();
    advanceClock(15 * MIN);
    await moveBooking(s.db, {
      shopId: s.shop.id,
      fromTripId: from.id,
      toTripId: s.trip.id,
      bookingId: seat.bookingId,
    });
    advanceClock(120 * MIN);
    const mark = await recordRollCall(s.db, {
      shopId: s.shop.id,
      tripId: s.trip.id,
      bookingId: s.ids[0] ?? "",
      recordedByPersonId: s.staff.id,
      status: "not_boarded",
      checkpoint: "after_dive_1",
    });
    const manifest = await getTripManifest(s.db, s.shop.id, s.trip.id, "after_dive_1");
    expect({ divers: manifest?.divers.length, mark: mark.ok ? "ok" : mark.reason }).toEqual({
      divers: 3,
      mark: "ok",
    });
  });

  it("ONE BY ONE: keeps the first companion moved when the second is moved", async () => {
    const s = await morning(6);
    const to = await insertTrip(s.db, s.shop.id, { capacity: 6 });
    const third = await createBookingParty(
      s.db,
      ["Lee Lead", "Cleo Two", "Dov Three"].map((fullName) => ({
        actor: "public" as const,
        shopId: s.shop.id,
        tripId: s.trip.id,
        fullName,
      })),
      { holdUntil: new Date(nowDate().getTime() + DAY) },
    );
    if (!third.ok) throw new Error("no party");
    advanceClock(DAY);
    for (const seat of third.bookings.slice(1))
      expect(
        await moveBooking(s.db, {
          shopId: s.shop.id,
          fromTripId: s.trip.id,
          toTripId: to.id,
          bookingId: seat.bookingId,
        }),
      ).toMatchObject({ ok: true });
    expect(await getTripRoster(s.db, s.shop.id, to.id)).toHaveLength(2);
  });

  it("CREW: a boat with nobody crewed still reads short over two checked-in divers", async () => {
    const s = await morning(6);
    advanceClock(DAY - 10 * MIN);
    for (const bookingId of s.ids)
      await checkInBooking(s.db, { shopId: s.shop.id, bookingId, recordedByPersonId: s.staff.id });
    const shop = await getShopById(s.db, s.shop.id);
    const gap = async () => {
      const trip = await getTripWithBooked(s.db, s.shop.id, s.trip.id);
      if (!trip || !shop) throw new Error("gone");
      return crewStanding({ trip, shop, staff: [], crewAssignments: [], credentials: new Map() })
        .crew.ratioGap.code;
    };
    const before = await gap();
    advanceClock(15 * MIN);
    expect({ before, after: await gap(), roster: (await s.roster()).length }).toEqual({
      before: "under_target",
      after: "under_target",
      roster: 2,
    });
  });
});
