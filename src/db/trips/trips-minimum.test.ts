import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking, createBooking } from "@/db/bookings/bookings";
import type { DbExecutor } from "@/db/client";
import { pagedShopActivity } from "@/db/day/shop-activity";
import { activityEvents, boats, crewNotices, tripsWithDeleted } from "@/db/schema";
import { createBoat } from "@/features/crew-and-boats/boats/store";
import { activityLine } from "@/i18n/activity-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import {
  MINIMUM_SEATS_DECISION_HOURS_DEFAULT,
  minimumSeatsDecisionAt,
} from "@/lib/trips/minimum-seats";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";
import { withRacingStatement } from "@/test/racing-statement";
import { insertBooking, insertPerson } from "@/test/rows";
import { getTripWithBooked, listStaff, setTripCrew, setTripStatus } from "./trips";
import { createTrip } from "./trips-create";
import {
  cancelDeparturesBelowMinimum,
  listDeparturesAwaitingMinimumDecision,
  listMinimumNotMetRecipients,
  reinstateTrip,
} from "./trips-minimum";

/**
 * The sweep that makes a minimum head count real (ADR
 * 20260813-minimum-head-count-departures). Everything here is about one
 * question the shop has promised a diver an answer to: did it fill by the
 * moment we said we'd decide?
 */

const NOW = new Date("2026-09-01T12:00:00Z");
/** 24h after `NOW`, so a 24-hour window puts the decision exactly at `NOW`. */
const TOMORROW = new Date("2026-09-02T12:00:00Z");

async function departure(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  shopId: string,
  over: {
    startsAt?: Date;
    capacity?: number;
    minimumBookings?: number | null;
    minimumDecisionHours?: number | null;
    title?: string;
  } = {},
) {
  const startsAt = over.startsAt ?? new Date("2026-09-05T12:00:00Z");
  const trip = await createTrip(db, {
    shopId,
    title: over.title ?? "Minimum-seat charter",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 3_600_000),
    capacity: over.capacity ?? 9,
    minimumBookings: over.minimumBookings === undefined ? 4 : over.minimumBookings,
    minimumDecisionHours: over.minimumDecisionHours === undefined ? 24 : over.minimumDecisionHours,
  });
  if (!trip) throw new Error("could not create the departure fixture");
  return trip;
}

async function seat(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  shopId: string,
  tripId: string,
  name: string,
) {
  const outcome = await createBooking(db, {
    shopId,
    tripId,
    actor: "staff",
    fullName: name,
    email: `${name.toLowerCase().replace(/\W+/g, "-")}@example.test`,
  });
  if (!outcome.ok) throw new Error(`could not seat ${name}: ${outcome.reason}`);
  return outcome;
}

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`); nothing here commits or races.
const ctx = fileScopedShopContext();

describe("listDeparturesAwaitingMinimumDecision", () => {
  it("ignores a departure that named no minimum", async () => {
    const { db, shop } = ctx;
    await departure(db, shop.id, {
      startsAt: TOMORROW,
      minimumBookings: null,
      minimumDecisionHours: null,
      title: "No minimum at all",
    });
    const due = await listDeparturesAwaitingMinimumDecision(db, { now: NOW });
    expect(due.map((row) => row.title)).not.toContain("No minimum at all");
  });

  it("ignores one whose decision moment is still ahead", async () => {
    const { db, shop } = ctx;
    await departure(db, shop.id, {
      startsAt: new Date("2026-09-05T12:00:00Z"),
      minimumDecisionHours: 24,
      title: "Deadline still ahead",
    });
    const due = await listDeparturesAwaitingMinimumDecision(db, { now: NOW });
    expect(due.map((row) => row.title)).not.toContain("Deadline still ahead");
  });

  /**
   * The SQL deadline and `minimumSeatsDecisionAt` are two expressions of one
   * rule, so this asserts them against each other rather than trusting that
   * they look alike: a trip whose computed decision moment is exactly `now` is
   * returned, and one an hour later is not.
   */
  it("lists one at its decision moment, and not one an hour short of it", async () => {
    const { db, shop } = ctx;
    const at = await departure(db, shop.id, {
      startsAt: TOMORROW,
      minimumDecisionHours: 24,
      title: "Exactly at the moment",
    });
    expect(minimumSeatsDecisionAt({ ...at, minimumDecisionHours: 24 })).toEqual(NOW);
    await departure(db, shop.id, {
      startsAt: TOMORROW,
      minimumDecisionHours: 23,
      title: "An hour short",
    });

    const titles = (await listDeparturesAwaitingMinimumDecision(db, { now: NOW })).map(
      (row) => row.title,
    );
    expect(titles).toContain("Exactly at the moment");
    expect(titles).not.toContain("An hour short");
  });

  it("uses the default window when the shop named a minimum but no window", async () => {
    const { db, shop } = ctx;
    await departure(db, shop.id, {
      // Exactly the default window ahead of `NOW`, so the decision is due now.
      startsAt: new Date(NOW.getTime() + MINIMUM_SEATS_DECISION_HOURS_DEFAULT * 3_600_000),
      minimumDecisionHours: null,
      title: "Default window",
    });
    const titles = (await listDeparturesAwaitingMinimumDecision(db, { now: NOW })).map(
      (row) => row.title,
    );
    expect(titles).toContain("Default window");
  });

  it("drops one that reached its minimum", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, {
      startsAt: TOMORROW,
      minimumBookings: 2,
      title: "Filled in time",
    });
    await seat(db, shop.id, trip.id, "Ada Filled");
    await seat(db, shop.id, trip.id, "Bo Filled");
    const titles = (await listDeparturesAwaitingMinimumDecision(db, { now: NOW })).map(
      (row) => row.title,
    );
    expect(titles).not.toContain("Filled in time");
  });

  /**
   * A trip that already left is a day that happened. Cancelling one would
   * rewrite it — and after a boat sails the minimum is moot regardless.
   */
  it("never touches a departure that has already left", async () => {
    const { db, shop } = ctx;
    await departure(db, shop.id, {
      startsAt: new Date("2026-08-30T12:00:00Z"),
      title: "Already sailed",
    });
    const titles = (await listDeparturesAwaitingMinimumDecision(db, { now: NOW })).map(
      (row) => row.title,
    );
    expect(titles).not.toContain("Already sailed");
  });

  it("clamps a minimum above capacity rather than reporting an unreachable one", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, {
      startsAt: TOMORROW,
      capacity: 3,
      minimumBookings: 8,
      title: "Minimum above the boat",
    });
    await seat(db, shop.id, trip.id, "Cy Aboard");
    await seat(db, shop.id, trip.id, "Di Aboard");
    await seat(db, shop.id, trip.id, "Eli Aboard");
    const titles = (await listDeparturesAwaitingMinimumDecision(db, { now: NOW })).map(
      (row) => row.title,
    );
    // Three of three seats sold is every seat there is, so the clamped minimum
    // is met and the departure runs.
    expect(titles).not.toContain("Minimum above the boat");
  });
});

describe("cancelDeparturesBelowMinimum", () => {
  it("cancels the short departure and reports what it was short by", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, {
      startsAt: TOMORROW,
      minimumBookings: 4,
      title: "Two of four",
    });
    await seat(db, shop.id, trip.id, "Fay Short");
    await seat(db, shop.id, trip.id, "Gus Short");

    const result = await cancelDeparturesBelowMinimum(db, { now: NOW });
    const swept = result.cancelled.find((row) => row.tripId === trip.id);
    expect(swept).toMatchObject({ minimum: 4, booked: 2, shopId: shop.id });
    expect((await getTripWithBooked(db, shop.id, trip.id))?.status).toBe("cancelled");
  });

  // The call-off is the system's, so its record names no person.
  // A staffer named here would be read as the one who called it, and would not
  // be told the boat they crew is off (a crew notice skips its own actor).
  it("records the call-off as the system's, and tells every crew member", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, { startsAt: TOMORROW, title: "Crewed and short" });
    const crewIds = [...new Set((await listStaff(db, shop.id)).map((row) => row.person.id))];
    await setTripCrew(db, shop.id, trip.id, crewIds.slice(0, 2));

    await cancelDeparturesBelowMinimum(db, { now: NOW });
    const notices = await db
      .select({ personId: crewNotices.personId, actorPersonId: crewNotices.actorPersonId })
      .from(crewNotices)
      .where(and(eq(crewNotices.tripId, trip.id), eq(crewNotices.change, "called_off")));
    expect(notices).toHaveLength(2);
    for (const notice of notices) expect(notice.actorPersonId).toBeNull();
  });

  // The staff trail says the system did it, and why, with no
  // actor: a null actor and a system reason, held together by a check.
  it("writes the call-off on the activity trail with a system reason and no actor", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, { startsAt: TOMORROW, title: "Trail and short" });
    await cancelDeparturesBelowMinimum(db, { now: NOW });
    await cancelDeparturesBelowMinimum(db, { now: NOW });
    const rows = await db
      .select()
      .from(activityEvents)
      .where(and(eq(activityEvents.tripId, trip.id), eq(activityEvents.shopId, shop.id)));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      code: "departure_called_off_automatically",
      actorPersonId: null,
      systemReason: "minimum_not_met",
      params: { reason: "minimum_not_met" },
    });
    // It reads as a sentence in both languages, with no name in it.
    for (const [locale, words] of [
      ["en-US", "Automatically called off: minimum not met"],
      ["es-ES", "Cancelada automáticamente: no se alcanzó el mínimo"],
    ] as const) {
      expect(activityLine(staffTranslator(locale), rows[0])).toBe(words);
    }
    // It shows on the shop's activity log with nobody named.
    const log = await pagedShopActivity(db, shop.id, {});
    expect(log.rows.find((row) => row.code === "departure_called_off_automatically")).toMatchObject(
      { actorPersonId: null, actorName: null },
    );
  });

  it("refuses an activity row with both an actor and a system reason, or neither", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, { startsAt: TOMORROW, title: "Constraint" });
    const [staff] = await listStaff(db, shop.id);
    if (!staff) throw new Error("seeded staff missing");
    const base = { shopId: shop.id, tripId: trip.id, code: "series_cancelled" };
    await expect(db.insert(activityEvents).values(base)).rejects.toThrow();
    await expect(
      db.insert(activityEvents).values({
        ...base,
        actorPersonId: staff.person.id,
        systemReason: "minimum_not_met",
      }),
    ).rejects.toThrow();
  });

  it("leaves the bookings alone, so the shop still knows who to tell", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, { startsAt: TOMORROW, title: "Who was aboard" });
    await seat(db, shop.id, trip.id, "Hana Told");

    await cancelDeparturesBelowMinimum(db, { now: NOW });
    const recipients = await listMinimumNotMetRecipients(db, shop.id, trip.id);
    expect(recipients.map((row) => row.fullName)).toContain("Hana Told");
    expect(recipients[0]?.email).toBe("hana-told@example.test");
  });

  it("tells a diver who booked from a shared inbox at that inbox", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, { startsAt: TOMORROW, title: "Shared inbox" });
    await seat(db, shop.id, trip.id, "Ann Hale");
    // Another name on Ann's address: their own record, mailed at the address typed.
    const bo = await createBooking(db, {
      shopId: shop.id,
      tripId: trip.id,
      actor: "public",
      fullName: "Bo Hale",
      email: "ann-hale@example.test",
    });
    if (!bo.ok) throw new Error(`could not seat Bo: ${bo.reason}`);

    await cancelDeparturesBelowMinimum(db, { now: NOW });
    const recipients = await listMinimumNotMetRecipients(db, shop.id, trip.id);
    expect(recipients.find((row) => row.bookingId === bo.bookingId)?.email).toBe(
      "ann-hale@example.test",
    );
  });

  /**
   * The race a conditional `UPDATE` exists to close: a seat sells between the
   * pass listing this departure and cancelling it. The seat has to win — the
   * boat now makes its numbers, and cancelling it would take a paying diver's
   * seat away over a count that was true a moment ago.
   */
  it("leaves a departure alone when the seat that saves it sells mid-pass", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, {
      startsAt: TOMORROW,
      minimumBookings: 2,
      title: "Saved at the buzzer",
    });
    await seat(db, shop.id, trip.id, "Ivy Early");

    // Exactly what the pass holds after listing: one seat short.
    const due = await listDeparturesAwaitingMinimumDecision(db, { now: NOW });
    expect(due.map((row) => row.tripId)).toContain(trip.id);

    // …and then the second diver books, before the write lands.
    await seat(db, shop.id, trip.id, "Jonas Late");

    const result = await cancelDeparturesBelowMinimum(db, { now: NOW });
    expect(result.cancelled.map((row) => row.tripId)).not.toContain(trip.id);
    expect((await getTripWithBooked(db, shop.id, trip.id))?.status).toBe("scheduled");
  });

  /** A second tick must not re-cancel, re-report, or re-email anybody. */
  it("is a no-op on a second pass", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, { startsAt: TOMORROW, title: "Swept once" });
    const first = await cancelDeparturesBelowMinimum(db, { now: NOW });
    expect(first.cancelled.map((row) => row.tripId)).toContain(trip.id);

    const second = await cancelDeparturesBelowMinimum(db, { now: NOW });
    expect(second.cancelled.map((row) => row.tripId)).not.toContain(trip.id);
    const [stored] = await db
      .select()
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(stored?.offlineMeetingGeneration).not.toBe(0);
  });

  /**
   * Reinstating is the shop overruling the sweep, and it clears the minimum
   * (`reinstateTripAction`). Without that the next tick would cancel the same
   * departure again and the shop would be arguing with a cron job.
   */
  it("does not re-cancel a departure whose minimum a human cleared", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, { startsAt: TOMORROW, title: "Run it anyway" });
    await cancelDeparturesBelowMinimum(db, { now: NOW });

    await reinstateTrip(db, { shopId: shop.id, tripId: trip.id, actorPersonId: null });

    const again = await cancelDeparturesBelowMinimum(db, { now: NOW });
    expect(again.cancelled.map((row) => row.tripId)).not.toContain(trip.id);
    expect((await getTripWithBooked(db, shop.id, trip.id))?.status).toBe("scheduled");
  });
});

describe("reinstateTrip and the boat's certificate", () => {
  async function calledOffWith(seats: number, certifiedPassengers: number | null) {
    const { db, shop } = ctx;
    const boat = await createBoat(db, { shopId: shop.id, name: "Papers", capacity: 12 });
    const trip = await departure(db, shop.id, { title: "Back on", minimumBookings: null });
    await db
      .update(tripsWithDeleted)
      .set({ boatId: boat.id })
      .where(eq(tripsWithDeleted.id, trip.id));
    const booked = [];
    for (let n = 1; n <= seats; n += 1) {
      booked.push(await seat(db, shop.id, trip.id, `Certified ${n}`));
    }
    await setTripStatus(db, { shopId: shop.id, tripId: trip.id, status: "cancelled" });
    await db.update(boats).set({ certifiedPassengers }).where(eq(boats.id, boat.id));
    const reinstate = () =>
      reinstateTrip(db, { shopId: shop.id, tripId: trip.id, actorPersonId: null });
    const status = async () => (await getTripWithBooked(db, shop.id, trip.id))?.status;
    return { db, shop, trip, booked, reinstate, status };
  }

  it("refuses while more seats are sold than the boat is certified for, and says how many", async () => {
    const run = await calledOffWith(4, 2);
    expect(await run.reinstate()).toEqual({ ok: false, reason: "over_certificate", over: 2 });
    expect(await run.status()).toBe("cancelled");
  });

  it("comes back once enough seats are cancelled", async () => {
    const run = await calledOffWith(3, 2);
    expect(await run.reinstate()).toEqual({ ok: false, reason: "over_certificate", over: 1 });
    await cancelBooking(run.db, run.shop.id, run.booked[0]?.bookingId ?? "");
    expect(await run.reinstate()).toMatchObject({ ok: true });
    expect(await run.status()).toBe("scheduled");
  });

  it.each([2, null])("comes back with two seats on a certificate for %s", async (certificate) => {
    const run = await calledOffWith(2, certificate);
    expect(await run.reinstate()).toMatchObject({ ok: true });
  });
});

describe("a sweep the desk gets in front of", () => {
  const takingTheDeparture = /^select "id" from "trips".*for no key update/;
  type Arrival = (db: DbExecutor, trip: { id: string; startsAt: Date }) => Promise<unknown>;

  it.each<[string, Arrival]>([
    [
      "a seat that makes its numbers",
      async (db, trip) => {
        const person = await insertPerson(db, ctx.shop.id, { fullName: "Last Seat" });
        await insertBooking(db, { shopId: ctx.shop.id, tripId: trip.id, personId: person.id });
      },
    ],
    [
      "a later start",
      (db, trip) =>
        db
          .update(tripsWithDeleted)
          .set({
            startsAt: new Date("2026-09-05T12:00:00Z"),
            endsAt: new Date("2026-09-05T16:00:00Z"),
          })
          .where(eq(tripsWithDeleted.id, trip.id)),
    ],
    [
      "a delete",
      (db, trip) =>
        db.update(tripsWithDeleted).set({ deletedAt: NOW }).where(eq(tripsWithDeleted.id, trip.id)),
    ],
  ])("leaves alone a departure that gets %s first", async (_name, arrive) => {
    const trip = await departure(ctx.db, ctx.shop.id, { startsAt: TOMORROW, minimumBookings: 1 });
    const racing = withRacingStatement(ctx.db, takingTheDeparture, (db) => arrive(db, trip));
    const { cancelled } = await cancelDeparturesBelowMinimum(racing, { now: NOW });
    expect(cancelled.map((row) => row.tripId)).not.toContain(trip.id);
    const [stored] = await ctx.db
      .select({ status: tripsWithDeleted.status })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.id, trip.id));
    expect(stored?.status).toBe("scheduled");
  });

  it("tells nobody it is off once staff have put it back on", async () => {
    const { db, shop } = ctx;
    const trip = await departure(db, shop.id, { startsAt: TOMORROW });
    await seat(db, shop.id, trip.id, "Still Coming");
    await cancelDeparturesBelowMinimum(db, { now: NOW });
    expect(await listMinimumNotMetRecipients(db, shop.id, trip.id)).toHaveLength(1);
    await reinstateTrip(db, { shopId: shop.id, tripId: trip.id, actorPersonId: null });
    expect(await listMinimumNotMetRecipients(db, shop.id, trip.id)).toEqual([]);
  });
});
