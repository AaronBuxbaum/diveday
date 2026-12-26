// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking, expireGroupHolds } from "@/db/bookings/bookings";
import { listDeparturesOnDates } from "@/db/bookings/interest-dates";
import { invitableSeats } from "@/db/bookings/interest-offers";
import { askForDeparture } from "@/db/bookings/interests";
import { startPaymentOperation } from "@/db/money/payment-operations";
import { bookings, paymentOperationIntents, shops, tripRequirements } from "@/db/schema";
import { seedRollCallEvidence } from "@/db/seed/roll-call-evidence";
import { checkInBooking, undoCheckInBooking } from "@/features/boarding/check-in/store";
import { publicAvailabilityTrips } from "@/features/bookings/availability";
import { crewStanding } from "@/features/trips/crew-standing";
import { getScheduleMonth } from "@/features/trips/schedule-month";
import { PAYMENT_CLAIM_STALE_AFTER_MS } from "@/lib/platform/attempts";
import { parseMonthKey } from "@/lib/time/calendar";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertStaff } from "@/test/rows";
import { setBookingPayment } from "@/test/seat-payment";
import { groupOfFourOnABoatOfFour, HOLD_MS } from "./group-hold-lapse.test-support";
import {
  getTripRoster,
  getTripWithBooked,
  heldSeatCounts,
  offsetUpcomingTripsWithCounts,
  openPublicFunDives,
  shopDayTripsWithCounts,
  weekBoard,
} from "./trips";

const ctx = fileScopedShopContext();
describe("a group hold past its deadline, before any sweep", () => {
  it("frees its seats on the public availability read at the deadline, not before", async () => {
    const { db, shop } = ctx;
    const { trip } = await groupOfFourOnABoatOfFour(ctx);
    const offered = async () =>
      (await publicAvailabilityTrips(db, shop)).find((row) => row.id === trip.id);
    advanceClock(HOLD_MS - 1);
    expect(await offered()).toBeUndefined();
    advanceClock(1);
    expect(await offered()).toMatchObject({ capacity: 4, booked: 0 });
  });

  it("counts the seats on the departure's own page as open, and keeps every person on its roster", async () => {
    const { db, shop } = ctx;
    const { trip } = await groupOfFourOnABoatOfFour(ctx);
    advanceClock(HOLD_MS);
    expect(await getTripWithBooked(db, shop.id, trip.id)).toMatchObject({ booked: 0 });
    expect(await getTripRoster(db, shop.id, trip.id)).toHaveLength(4);
    expect(await heldSeatCounts(db, shop.id, trip.id)).toEqual({ aboard: 4, divers: 4 });
  });

  it("sizes the crew on the people still on the roster, never on the seats for sale", async () => {
    const { db, shop } = ctx;
    const { trip, seatId } = await groupOfFourOnABoatOfFour(ctx);
    await db.update(bookings).set({ participantType: "snorkeler" }).where(eq(bookings.id, seatId));
    advanceClock(HOLD_MS);
    const roster = { booked: 0, rosterSize: 4, rosterDivers: 3 };
    const [page, listed] = await Promise.all([
      getTripWithBooked(db, shop.id, trip.id),
      offsetUpcomingTripsWithCounts(db, shop.id, { limit: 200, now: nowDate() }),
    ]);
    if (!page) throw new Error("the departure did not read back");
    expect(page).toMatchObject({ ...roster, rosterSnorkelers: 1 });
    expect(listed.trips.find((entry) => entry.id === trip.id)).toMatchObject(roster);
    const standing = crewStanding({
      trip: page,
      shop,
      staff: [],
      crewAssignments: [],
      credentials: new Map(),
    });
    expect(standing.crew.ratioGap).not.toEqual({ code: "none" });
    const day = calendarDateInTimezone(trip.startsAt, shop.timezone);
    const onDay = await shopDayTripsWithCounts(db, shop.id, day, shop.timezone, nowDate());
    expect(onDay.find((entry) => entry.id === trip.id)).toMatchObject({ booked: 4 });
  });

  it("frees the seats on every board, month and list that offers them, at once", async () => {
    const { db, shop } = ctx;
    const { trip } = await groupOfFourOnABoatOfFour(ctx, 30 * HOUR_MS);
    const day = calendarDateInTimezone(trip.startsAt, shop.timezone);
    const month = parseMonthKey(day.slice(0, 7));
    if (!month) throw new Error("the departure's month did not parse");
    const everyCount = async () => {
      const now = nowDate();
      const [week, months, picker, dates, open] = await Promise.all([
        weekBoard(db, shop.id, day, shop.timezone, now),
        getScheduleMonth(db, shop, { month, now }),
        offsetUpcomingTripsWithCounts(db, shop.id, { limit: 200, now }),
        listDeparturesOnDates(db, shop.id, [day], shop.timezone),
        openPublicFunDives(db, [shop.id], {
          from: now,
          to: new Date(now.getTime() + 72 * HOUR_MS),
        }),
      ]);
      const onDay = months.weeks.flat().flatMap((entry) => entry.departures);
      return {
        week: [...Object.values(week.days).flat(), ...week.spans].find(
          (entry) => entry.tripId === trip.id,
        )?.booked,
        month: onDay.find((entry) => entry.tripId === trip.id)?.booked,
        picker: picker.trips.find((entry) => entry.id === trip.id)?.booked,
        dates: dates.find((entry) => entry.tripId === trip.id)?.seatsLeft,
        open: open.find((entry) => entry.id === trip.id)?.seatsLeft,
      };
    };
    advanceClock(HOLD_MS - 1);
    expect(await everyCount()).toEqual({ week: 4, month: 4, picker: 4, dates: 0, open: undefined });
    advanceClock(1);
    expect(await everyCount()).toEqual({ week: 0, month: 0, picker: 0, dates: 4, open: 4 });
  });

  it("sends a diver to the open seat rather than the wait list, and invites up to that many", async () => {
    const { db, shop } = ctx;
    const { trip } = await groupOfFourOnABoatOfFour(ctx);
    await db.update(shops).set({ waitlistEnabled: true }).where(eq(shops.id, shop.id));
    const ask = (email: string) =>
      askForDeparture(db, { shopId: shop.id, tripId: trip.id, fullName: "Kim Waiting", email });
    advanceClock(HOLD_MS - 1);
    expect(await invitableSeats(db, trip)).toBe(0);
    expect(await ask("kim-waiting@example.com")).toMatchObject({ ok: true });
    advanceClock(1);
    expect(await invitableSeats(db, trip)).toBe(4);
    expect(await ask("kim-later@example.com")).toEqual({ ok: false, reason: "trip_available" });
  });

  it("agrees with the sale, which sells exactly the seats the count called open", async () => {
    const { db, shop } = ctx;
    const { trip, seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seatId,
      status: "paid",
      currency: "usd",
      amountCents: 10_000,
    });
    advanceClock(HOLD_MS);
    expect(await taken()).toBe(1);
    const sell = (fullName: string) =>
      createBooking(db, { actor: "staff", shopId: shop.id, tripId: trip.id, fullName });
    for (const name of ["Eve One", "Fay Two", "Gil Three"])
      expect(await sell(name)).toMatchObject({ ok: true });
    expect(await taken()).toBe(4);
    expect(await sell("Hal Four")).toEqual({ ok: false, reason: "trip_full" });
  });

  it("reads a seat as taken again when its payment lands after the deadline", async () => {
    const { db, shop } = ctx;
    const { seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
    advanceClock(HOLD_MS);
    expect(await taken()).toBe(0);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seatId,
      status: "paid",
      currency: "usd",
      amountCents: 10_000,
    });
    expect(await taken()).toBe(1);
  });
});

describe("a seat whose deadline passed but which the sweep would keep", () => {
  it.each(["paid", "deposit_paid", "partly_refunded", "waived"] as const)(
    "stays taken when it is %s and still carries a deadline",
    async (status) => {
      const { db, shop } = ctx;
      const { seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
      await setBookingPayment(db, {
        shopId: shop.id,
        bookingId: seatId,
        status,
        currency: "usd",
        amountCents: 5_000,
      });
      advanceClock(HOLD_MS);
      await db.update(bookings).set({ groupHoldUntil: nowDate() }).where(eq(bookings.id, seatId));
      expect(await taken()).toBe(1);
      expect(await expireGroupHolds(db)).toBe(3);
      expect(await taken()).toBe(1);
    },
  );

  it("is free when its payment record says it is unpaid", async () => {
    const { db, shop } = ctx;
    const { seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seatId,
      status: "unpaid",
      currency: "usd",
    });
    advanceClock(HOLD_MS);
    expect(await taken()).toBe(0);
  });

  it("stays taken while its checkout is opening, and is free once that call is stale", async () => {
    const { db, shop } = ctx;
    const { seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
    advanceClock(HOLD_MS);
    const intent = await startPaymentOperation(db, {
      shopId: shop.id,
      bookingId: seatId,
      kind: "checkout_session",
    });
    await db
      .update(bookings)
      .set({ pendingCheckoutIntentId: intent.id })
      .where(eq(bookings.id, seatId));
    advanceClock(PAYMENT_CLAIM_STALE_AFTER_MS);
    expect(await taken()).toBe(1);
    advanceClock(1);
    expect(await taken()).toBe(0);
  });

  it("is free when the checkout call it points at has finished", async () => {
    const { db, shop } = ctx;
    const { seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
    advanceClock(HOLD_MS);
    const intent = await startPaymentOperation(db, {
      shopId: shop.id,
      bookingId: seatId,
      kind: "checkout_session",
    });
    await db
      .update(bookings)
      .set({ pendingCheckoutIntentId: intent.id })
      .where(eq(bookings.id, seatId));
    await db
      .update(paymentOperationIntents)
      .set({ status: "failed" })
      .where(eq(paymentOperationIntents.id, intent.id));
    expect(await taken()).toBe(0);
  });

  it("stays taken once the crew have marked the seat at roll call", async () => {
    const { db, shop } = ctx;
    const { trip, seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
    advanceClock(HOLD_MS);
    const staffer = await insertStaff(db, shop.id, ["divemaster"]);
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: trip.id,
      bookingId: seatId,
      recordedByPersonId: staffer.id,
      status: "boarded",
      checkpoint: "departure",
      occurredAt: nowDate(),
    });
    expect(await taken()).toBe(1);
  });

  it("stays taken when the diver's only mark is on the crew list, and the sweep keeps it", async () => {
    const { db, shop } = ctx;
    const { trip, seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
    advanceClock(HOLD_MS);
    const staffer = await insertStaff(db, shop.id, ["divemaster"]);
    await db.update(bookings).set({ personId: staffer.id }).where(eq(bookings.id, seatId));
    expect(await taken()).toBe(0);
    await seedRollCallEvidence(db, {
      shopId: shop.id,
      tripId: trip.id,
      subjectKind: "crew",
      crewPersonId: staffer.id,
      recordedByPersonId: staffer.id,
      status: "boarded",
      checkpoint: "departure",
      occurredAt: nowDate(),
    });
    expect(await taken()).toBe(1);
    expect(await expireGroupHolds(db)).toBe(3);
    expect(await taken()).toBe(1);
  });

  it("stays taken while the desk has the diver checked in, and is free once that is undone", async () => {
    const { db, shop } = ctx;
    const { trip, seatId, taken } = await groupOfFourOnABoatOfFour(ctx);
    await db
      .update(tripRequirements)
      .set({ minimumCertificationLevel: null, requiresWaiver: false })
      .where(eq(tripRequirements.tripId, trip.id));
    const staffer = await insertStaff(db, shop.id, ["divemaster"]);
    const seat = { shopId: shop.id, bookingId: seatId, recordedByPersonId: staffer.id };
    advanceClock(HOLD_MS);
    expect(await checkInBooking(db, seat)).toMatchObject({ ok: true });
    expect(await taken()).toBe(1);
    expect(await undoCheckInBooking(db, seat)).toMatchObject({ ok: true });
    expect(await taken()).toBe(0);
  });

  it("stays taken from the departure's own start, when everyone on the list counts", async () => {
    const { taken } = await groupOfFourOnABoatOfFour(ctx, HOLD_MS + HOUR_MS);
    advanceClock(HOLD_MS + HOUR_MS - 1);
    expect(await taken()).toBe(0);
    advanceClock(1);
    expect(await taken()).toBe(4);
  });
});
