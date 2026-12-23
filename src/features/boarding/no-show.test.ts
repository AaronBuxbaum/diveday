import { and, count, desc, eq, inArray, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { standingArrivalStatus } from "@/db/boarding/arrival-provenance";
import { recordRollCall } from "@/db/boarding/manifests";
import { createBooking } from "@/db/bookings/bookings";
import {
  activityEvents,
  bookingArrivalEvents,
  bookingPaymentEvents,
  bookingPayments,
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  courses,
  orderLineItems,
  orders,
  paymentOperationIntents,
  peopleWithRemoved,
  rollCallEventsBothSubjects,
  shops,
  tripsWithDeleted,
} from "@/db/schema/index";
import { createTrip, getTripRoster, listStaff, setTripCrew, setTripStatus } from "@/db/trips/trips";
import { seatHeld } from "@/db/trips/trips-queries";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { completeWaiver, issueWaiverRequest } from "@/db/waivers/waivers";
import { MINUTE_MS, nowMs } from "@/lib/time/clock";
import { emptyMedicalAnswers, RSTC_QUESTIONNAIRE } from "@/lib/waivers/medical";
import { fileScopedShopContext } from "@/test/db";
import { checkInBooking, undoCheckInBooking } from "./check-in/store";
import { markBookingNoShow, undoBookingNoShow } from "./no-show";

const fileCtx = fileScopedShopContext();

/**
 * The first writer of `bookings.status = "no_show"`: it may not mark a diver the crew
 * recorded aboard absent, and may not touch money.
 */

const MONEY_TABLES = {
  orders,
  orderLineItems,
  bookingPayments,
  bookingPaymentEvents,
  checkoutsOfEitherPurpose,
  checkoutBookingsOfEitherPurpose,
  paymentOperationIntents,
} as const;

async function moneyRowCounts(db: Awaited<ReturnType<typeof context>>["db"]) {
  const counts: Record<string, number> = {};
  for (const [name, table] of Object.entries(MONEY_TABLES)) {
    const [row] = await db.select({ rows: count() }).from(table);
    counts[name] = row?.rows ?? 0;
  }
  return counts;
}

async function context() {
  const { db, shop } = fileCtx;
  const trip = (await upcomingTripsWithCounts(db, shop.id)).find(
    (candidate) => candidate.title === "Two-Tank Reef — Molasses & French",
  );
  if (!trip) throw new Error("seeded reef trip missing");
  const [staff] = await listStaff(db, shop.id);
  if (!staff) throw new Error("seeded staff missing");
  const [seat] = await getTripRoster(db, shop.id, trip.id);
  if (!seat) throw new Error("seeded booking missing");
  return {
    db,
    shop,
    trip,
    staffId: staff.person.id,
    bookingId: seat.booking.id,
    personId: seat.person.id,
    personName: seat.person.fullName,
    /** Inside the arrivals window, ten minutes after the boat left without them. */
    now: new Date(trip.startsAt.getTime() + 10 * MINUTE_MS),
  };
}

async function statusOf(db: Awaited<ReturnType<typeof context>>["db"], bookingId: string) {
  const [row] = await db
    .select({ status: bookings.status })
    .from(bookings)
    .where(eq(bookings.id, bookingId));
  return row?.status;
}

/** The seats a departure is actually holding, which is what every cap counts. */
async function heldSeats(db: Awaited<ReturnType<typeof context>>["db"], tripId: string) {
  const [row] = await db
    .select({ seats: count(bookings.id) })
    .from(bookings)
    .where(and(eq(bookings.tripId, tripId), seatHeld));
  return row?.seats ?? 0;
}

/**
 * Checks in through `checkInBooking`, not a hand-written arrival row, so the trail this
 * module reads comes from the real path. Readiness gates the tap, so the waiver is signed first.
 */
async function checkInAtTheDesk(ctx: Awaited<ReturnType<typeof context>>): Promise<void> {
  const issued = await issueWaiverRequest(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: ctx.bookingId,
  });
  if (!issued.ok) throw new Error("waiver request refused");
  await completeWaiver(ctx.db, issued.key, {
    signerName: ctx.personName,
    agreed: true,
    medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
  });
  const outcome = await checkInBooking(ctx.db, {
    shopId: ctx.shop.id,
    bookingId: ctx.bookingId,
    recordedByPersonId: ctx.staffId,
    now: ctx.now,
  });
  if (!outcome.ok) {
    const blockers = "blockers" in outcome ? JSON.stringify(outcome.blockers) : "";
    throw new Error(`check-in refused: ${outcome.reason} ${blockers}`);
  }
}

/** The seat's arrival statements, newest first — the three keys every reader of
 * this trail orders by (`src/db/boarding/arrival-provenance.ts`). */
async function arrivalTrail(db: Awaited<ReturnType<typeof context>>["db"], bookingId: string) {
  const rows = await db
    .select({ status: bookingArrivalEvents.status })
    .from(bookingArrivalEvents)
    .where(eq(bookingArrivalEvents.bookingId, bookingId))
    .orderBy(
      desc(bookingArrivalEvents.occurredAt),
      desc(bookingArrivalEvents.createdAt),
      desc(bookingArrivalEvents.seq),
    );
  return rows.map((row) => row.status);
}

/**
 * A solo-instructor intro session on a roomy hull, so only the 2:1 ratio can refuse a seat;
 * far out so it never lands among the seeded trips other tests read.
 */
const INTRO_SESSION_OFFSET_MS = 180 * 24 * 60 * 60 * 1000;

async function introSession(db: Awaited<ReturnType<typeof context>>["db"], shopId: string) {
  const [course] = await db
    .select()
    .from(courses)
    .where(and(eq(courses.shopId, shopId), eq(courses.title, "Discover Scuba Diving")));
  if (!course) throw new Error("Discover Scuba Diving course missing");
  const instructor = (await listStaff(db, shopId)).find((entry) =>
    entry.roles.includes("instructor"),
  );
  if (!instructor) throw new Error("seeded instructor missing");
  const startsAt = new Date(nowMs() + INTRO_SESSION_OFFSET_MS);
  const trip = await createTrip(db, {
    shopId,
    courseId: course.id,
    title: "Discover Scuba — counter undo test",
    startsAt,
    endsAt: new Date(startsAt.getTime() + 4 * 60 * 60 * 1000),
    capacity: 12,
    plannedDives: 2,
  });
  if (!trip) throw new Error("failed to create intro test trip");
  if (!(await setTripCrew(db, shopId, trip.id, [instructor.person.id]))) {
    throw new Error("failed to assign instructor");
  }
  return trip;
}

/** A second shop with its own departure, diver and seat, to hand each reader a row that is not this shop's. */
async function otherTenant(db: Awaited<ReturnType<typeof context>>["db"], now: Date, slug: string) {
  const [shop] = await db
    .insert(shops)
    .values({ name: "Other Reef", slug, timezone: "America/New_York" })
    .returning();
  if (!shop) throw new Error("other shop insert failed");
  const [stranger] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Someone Else" })
    .returning();
  const [trip] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Their Reef Run",
      startsAt: new Date(now.getTime() + 10 * MINUTE_MS),
      endsAt: new Date(now.getTime() + 4 * 60 * MINUTE_MS),
      capacity: 6,
    })
    .returning();
  if (!stranger || !trip) throw new Error("other tenant fixture failed");
  const [seat] = await db
    .insert(bookings)
    .values({ bookedAs: "diver", shopId: shop.id, tripId: trip.id, personId: stranger.id })
    .returning();
  if (!seat) throw new Error("other tenant booking failed");
  return { shop, stranger, trip, seat };
}

async function seatStudents(
  db: Awaited<ReturnType<typeof context>>["db"],
  shopId: string,
  tripId: string,
  seats: number,
) {
  const ids: string[] = [];
  for (let i = 0; i < seats; i++) {
    const suffix = `${tripId.slice(0, 8)}-${ids.length}-${seats}`;
    const outcome = await createBooking(db, {
      actor: "staff",
      shopId,
      tripId,
      fullName: `DSD Student ${suffix}`,
      email: `dsd-student-${suffix}@example.com`,
    });
    if (!outcome.ok) throw new Error(`intro seat refused: ${outcome.reason}`);
    ids.push(outcome.bookingId);
  }
  return ids;
}

describe("markBookingNoShow", () => {
  it("records the absence and writes the trail line that says who released the seat", async () => {
    const { db, shop, trip, staffId, bookingId, personName, now } = await context();

    const outcome = await markBookingNoShow(db, {
      shopId: shop.id,
      bookingId,
      recordedByPersonId: staffId,
      now,
    });

    expect(outcome).toEqual({ ok: true, bookingId, tripId: trip.id, personName });
    expect(await statusOf(db, bookingId)).toBe("no_show");
    const trail = await db
      .select({ code: activityEvents.code, params: activityEvents.params })
      .from(activityEvents)
      .where(
        and(eq(activityEvents.bookingId, bookingId), eq(activityEvents.code, "booking_no_show")),
      );
    expect(trail).toHaveLength(1);
    expect(trail[0]?.params).toMatchObject({ diver: personName });
  });

  /**
   * `findSimilarDivers` and `peopleWhoDivedBefore` read the standing `arrived` row, so a
   * `cleared` row written here would cost the diver a day off their surface interval.
   */
  it("leaves the sighting the desk already made standing on the trail", async () => {
    const ctx = await context();
    await checkInAtTheDesk(ctx);
    expect(await arrivalTrail(ctx.db, ctx.bookingId)).toEqual(["arrived"]);

    expect(
      await markBookingNoShow(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.bookingId,
        recordedByPersonId: ctx.staffId,
        now: ctx.now,
      }),
    ).toMatchObject({ ok: true });

    expect(await statusOf(ctx.db, ctx.bookingId)).toBe("no_show");
    expect(await arrivalTrail(ctx.db, ctx.bookingId)).toEqual(["arrived"]);
  });

  /**
   * `inAfterDivePopulation` decides who may be in the water from `roll_call_events` alone, so
   * a checkpoint result written here would put every released seat on the "still in the water" row.
   */
  it("writes nothing into the crew's roll call", async () => {
    const { db, shop, trip, staffId, bookingId, now } = await context();

    expect(
      await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toMatchObject({ ok: true });

    expect(
      await db
        .select({ rows: count() })
        .from(rollCallEventsBothSubjects)
        .where(
          and(
            eq(rollCallEventsBothSubjects.shopId, shop.id),
            eq(rollCallEventsBothSubjects.tripId, trip.id),
          ),
        ),
    ).toEqual([{ rows: 0 }]);
  });

  /** Refunding, keeping the fare or letting it go for a missed boat is a person's decision on the order. */
  it("moves no money at all", async () => {
    const { db, shop, staffId, bookingId, now } = await context();
    const before = await moneyRowCounts(db);
    const paymentsBefore = await db
      .select()
      .from(bookingPayments)
      .where(eq(bookingPayments.bookingId, bookingId));

    expect(
      await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toMatchObject({ ok: true });

    expect(await moneyRowCounts(db)).toEqual(before);
    expect(
      await db.select().from(bookingPayments).where(eq(bookingPayments.bookingId, bookingId)),
    ).toEqual(paymentsBefore);
  });

  it("refuses a diver roll call already recorded aboard", async () => {
    const { db, shop, trip, staffId, bookingId, personName, now } = await context();
    const issued = await issueWaiverRequest(db, { shopId: shop.id, bookingId });
    if (!issued.ok) throw new Error("waiver request refused");
    await completeWaiver(db, issued.key, {
      signerName: personName,
      agreed: true,
      medicalAnswers: emptyMedicalAnswers(RSTC_QUESTIONNAIRE),
    });
    expect(
      await recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId,
        recordedByPersonId: staffId,
        status: "boarded",
      }),
    ).toMatchObject({ ok: true });

    expect(
      await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toEqual({ ok: false, reason: "already_boarded" });
    expect(await statusOf(db, bookingId)).not.toBe("no_show");
  });

  /**
   * A diver who joined at the second site has no departure event, so the refusal cannot read
   * the departure checkpoint alone. No waiver: readiness gates boarding at the dock only.
   */
  it("refuses a diver the crew counted at an after-dive checkpoint", async () => {
    const { db, shop, trip, staffId, bookingId, now } = await context();
    expect(
      await recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId,
        recordedByPersonId: staffId,
        status: "boarded",
        checkpoint: "after_dive_1",
      }),
    ).toMatchObject({ ok: true });

    expect(
      await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toEqual({ ok: false, reason: "already_boarded" });
    expect(await statusOf(db, bookingId)).not.toBe("no_show");
  });

  /**
   * After a dive `not_boarded` means "did not come back": somebody may still be in the water.
   * No departure event, since `recordRollCall` accepts an after-dive result without one.
   */
  it("refuses a diver the crew recorded missing after a dive", async () => {
    const { db, shop, trip, staffId, bookingId, now } = await context();
    expect(
      await recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId,
        recordedByPersonId: staffId,
        status: "not_boarded",
        checkpoint: "after_dive_1",
      }),
    ).toMatchObject({ ok: true });

    expect(
      await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toEqual({ ok: false, reason: "already_missing_after_dive" });
    expect(await statusOf(db, bookingId)).not.toBe("no_show");
  });

  /**
   * At the dock `not_boarded` means "never left". This fails if the refusal reads
   * `carryForwardNotBoarded` instead of persisted rows.
   */
  it("still releases the seat of a diver the crew recorded ashore at the dock", async () => {
    const { db, shop, trip, staffId, bookingId, now } = await context();
    expect(
      await recordRollCall(db, {
        shopId: shop.id,
        tripId: trip.id,
        bookingId,
        recordedByPersonId: staffId,
        status: "not_boarded",
      }),
    ).toMatchObject({ ok: true });

    // No after-dive row of any kind — only the dock's, carried forward by a
    // helper this path deliberately does not ask.
    expect(
      await db
        .select({ rows: count() })
        .from(rollCallEventsBothSubjects)
        .where(
          and(
            eq(rollCallEventsBothSubjects.bookingId, bookingId),
            eq(rollCallEventsBothSubjects.checkpoint, "departure"),
          ),
        ),
    ).toEqual([{ rows: 1 }]);

    expect(
      await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toMatchObject({ ok: true });
    expect(await statusOf(db, bookingId)).toBe("no_show");
  });

  /** A diver late for the shop's dock call has not missed the boat. */
  it("refuses before the boat leaves and after the counter stops looking back", async () => {
    const { db, shop, trip, staffId, bookingId } = await context();
    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId,
        recordedByPersonId: staffId,
        // Past the shop's own dock call, and still ten minutes before the lines come off.
        now: new Date(trip.startsAt.getTime() - 10 * MINUTE_MS),
      }),
    ).toEqual({ ok: false, reason: "before_departure" });
    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId,
        recordedByPersonId: staffId,
        now: new Date(trip.startsAt.getTime() + 7 * 60 * MINUTE_MS),
      }),
    ).toEqual({ ok: false, reason: "window_closed" });
    expect(await statusOf(db, bookingId)).not.toBe("no_show");
  });

  it("refuses a second tap on a seat already marked", async () => {
    const { db, shop, staffId, bookingId, now } = await context();
    const input = { shopId: shop.id, bookingId, recordedByPersonId: staffId, now };
    expect(await markBookingNoShow(db, input)).toMatchObject({ ok: true });
    expect(await markBookingNoShow(db, input)).toEqual({ ok: false, reason: "already_marked" });
  });

  it("refuses a seat the diver gave up", async () => {
    const { db, shop, staffId, bookingId, now } = await context();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, bookingId));
    expect(
      await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toEqual({ ok: false, reason: "not_booked" });
  });

  it("refuses a recorder who is not this shop's staff", async () => {
    const { db, shop, bookingId, personName, now } = await context();
    const [diver] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, personName)))
      .limit(1);
    if (!diver) throw new Error("seeded diver missing");
    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId,
        recordedByPersonId: diver.id,
        now,
      }),
    ).toEqual({ ok: false, reason: "staff_not_found" });
  });

  /**
   * A booking belonging to another tenant is **not found** — never refused on
   * its merits, which would confirm to one shop that a seat exists at another.
   */
  it("never reaches across shops", async () => {
    const { db, shop, staffId, now } = await context();
    const { seat: theirSeat } = await otherTenant(db, now, "other-reef-no-show");

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: theirSeat.id,
        recordedByPersonId: staffId,
        now,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await statusOf(db, theirSeat.id)).toBe("booked");
  });
});

describe("undoBookingNoShow", () => {
  it("puts the diver back on the expected list and keeps both taps on the trail", async () => {
    const { db, shop, trip, staffId, bookingId, now } = await context();
    await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now });

    expect(
      await undoBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toEqual({ ok: true, bookingId, tripId: trip.id, state: "applied" });
    expect(await statusOf(db, bookingId)).toBe("booked");
    const trail = await db
      .select({ code: activityEvents.code })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.bookingId, bookingId),
          inArray(activityEvents.code, ["booking_no_show", "booking_no_show_undone"]),
        ),
      );
    expect(trail.map((row) => row.code).sort()).toEqual([
      "booking_no_show",
      "booking_no_show_undone",
    ]);
  });

  /** The arrival trail, which the mark leaves alone, is the only record of whether the desk had seen the diver. */
  it("puts a diver the desk had already seen back as checked in", async () => {
    const ctx = await context();
    await checkInAtTheDesk(ctx);
    const seatsBefore = await heldSeats(ctx.db, ctx.trip.id);
    await markBookingNoShow(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.bookingId,
      recordedByPersonId: ctx.staffId,
      now: ctx.now,
    });

    expect(
      await undoBookingNoShow(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.bookingId,
        recordedByPersonId: ctx.staffId,
        now: ctx.now,
      }),
    ).toMatchObject({ ok: true });
    expect(await statusOf(ctx.db, ctx.bookingId)).toBe("booked");
    const { db, shop, trip, bookingId } = ctx;
    expect(await standingArrivalStatus(db, { shopId: shop.id, tripId: trip.id, bookingId })).toBe(
      "arrived",
    );
    expect(await heldSeats(ctx.db, ctx.trip.id)).toBe(seatsBefore);
  });

  it("puts a seat whose sighting was taken back before the mark back as booked", async () => {
    const ctx = await context();
    await checkInAtTheDesk(ctx);
    expect(
      await undoCheckInBooking(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.bookingId,
        recordedByPersonId: ctx.staffId,
        now: ctx.now,
      }),
    ).toMatchObject({ ok: true });
    await markBookingNoShow(ctx.db, {
      shopId: ctx.shop.id,
      bookingId: ctx.bookingId,
      recordedByPersonId: ctx.staffId,
      now: ctx.now,
    });

    expect(
      await undoBookingNoShow(ctx.db, {
        shopId: ctx.shop.id,
        bookingId: ctx.bookingId,
        recordedByPersonId: ctx.staffId,
        now: ctx.now,
      }),
    ).toMatchObject({ ok: true });
    expect(await arrivalTrail(ctx.db, ctx.bookingId)).toEqual(["cleared", "arrived"]);
    expect(await statusOf(ctx.db, ctx.bookingId)).toBe("booked");
  });

  /** The freed seat may be resold; the refusal leaves a trail line so the shop can reconcile the departure. */
  it("refuses a resold seat and puts the attempt on the trail", async () => {
    const { db, shop, trip, staffId, bookingId, now } = await context();
    await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now });

    // The seat went to somebody else: every place on the boat is now held by a
    // booking that is not this one.
    const [held] = await db
      .select({ seats: count(bookings.id) })
      .from(bookings)
      .where(and(eq(bookings.tripId, trip.id), seatHeld));
    await db
      .update(tripsWithDeleted)
      .set({ capacity: held?.seats ?? 0 })
      .where(eq(tripsWithDeleted.id, trip.id));

    expect(
      await undoBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toMatchObject({ ok: true, state: "conflict", conflict: "trip_full" });
    expect(await statusOf(db, bookingId)).toBe("no_show");
    const undone = await db
      .select({ code: activityEvents.code })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.bookingId, bookingId),
          eq(activityEvents.code, "booking_no_show_undone"),
        ),
      );
    expect(undone).toHaveLength(0);
    // Which limit refused, because the two ask for different next acts: a sold
    // seat means find the diver another boat.
    const refused = await db
      .select({ params: activityEvents.params })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.bookingId, bookingId),
          eq(activityEvents.code, "booking_no_show_undo_refused"),
        ),
      );
    expect(refused).toHaveLength(1);
    expect(refused[0]?.params).toMatchObject({ reason: "trip_full" });
  });

  /** An intro session seats two students per instructor whatever the boat holds (`src/lib/training/course-ratios.ts`). */
  it("refuses an undo that would put a third student on a two-seat intro session", async () => {
    const { db, shop, staffId } = await context();
    const trip = await introSession(db, shop.id);
    const now = new Date(trip.startsAt.getTime() + 10 * MINUTE_MS);
    const [late, onTime] = await seatStudents(db, shop.id, trip.id, 2);
    if (!late || !onTime) throw new Error("setup bookings failed");

    expect(
      await markBookingNoShow(db, {
        shopId: shop.id,
        bookingId: late,
        recordedByPersonId: staffId,
        now,
      }),
    ).toMatchObject({ ok: true });
    // The walk-up is legitimate: the session is back at its two students, and
    // the boat still shows ten empty seats.
    await seatStudents(db, shop.id, trip.id, 1);

    expect(
      await undoBookingNoShow(db, {
        shopId: shop.id,
        bookingId: late,
        recordedByPersonId: staffId,
        now,
      }),
    ).toMatchObject({ ok: true, state: "conflict", conflict: "course_ratio_full" });
    expect(await statusOf(db, late)).toBe("no_show");
    // The ratio refusal reads as itself on the trail, not as the sold-seat one:
    // this session needs another instructor, not another boat.
    const refused = await db
      .select({ params: activityEvents.params })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.bookingId, late),
          eq(activityEvents.code, "booking_no_show_undo_refused"),
        ),
      );
    expect(refused).toHaveLength(1);
    expect(refused[0]?.params).toMatchObject({ reason: "course_ratio_full" });
    // Two students in the water, which is what one instructor may take. The
    // roster itself still lists three rows — the marked one among them, wearing
    // "Not here" — so the seats are counted, not the lines.
    expect(await heldSeats(db, trip.id)).toBe(2);
  });

  it("still undoes onto an intro session while the ratio genuinely has room", async () => {
    const { db, shop, staffId } = await context();
    const trip = await introSession(db, shop.id);
    const now = new Date(trip.startsAt.getTime() + 10 * MINUTE_MS);
    const [late] = await seatStudents(db, shop.id, trip.id, 2);
    if (!late) throw new Error("setup bookings failed");
    await markBookingNoShow(db, {
      shopId: shop.id,
      bookingId: late,
      recordedByPersonId: staffId,
      now,
    });

    expect(
      await undoBookingNoShow(db, {
        shopId: shop.id,
        bookingId: late,
        recordedByPersonId: staffId,
        now,
      }),
    ).toMatchObject({ ok: true });
    expect(await statusOf(db, late)).toBe("booked");
  });

  /** The undo answers the way `restoreBooking` does: reinstating the trip is the recovery. */
  it("refuses an undo onto a departure the shop canceled in between", async () => {
    const { db, shop, trip, staffId, bookingId, now } = await context();
    await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now });
    expect(
      await setTripStatus(db, { shopId: shop.id, tripId: trip.id, status: "cancelled" }),
    ).toBeTruthy();

    expect(
      await undoBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toMatchObject({ ok: true, state: "conflict", conflict: "trip_cancelled" });
    expect(await statusOf(db, bookingId)).toBe("no_show");
    // No undo, and one line saying why not: the desk saw
    // the diver, and the trail keeps that the called-off boat could not take
    // them. Reinstating the departure is still the recovery.
    const written = await db
      .select({
        code: activityEvents.code,
        reason: sql`${activityEvents.params}->>'reason'`,
      })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.bookingId, bookingId),
          inArray(activityEvents.code, ["booking_no_show_undone", "booking_no_show_undo_refused"]),
        ),
      );
    expect(written).toEqual([{ code: "booking_no_show_undo_refused", reason: "trip_cancelled" }]);
  });

  it("refuses a seat nobody marked", async () => {
    const { db, shop, staffId, bookingId, now } = await context();
    expect(
      await undoBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toEqual({ ok: false, reason: "not_marked" });
  });

  it("moves no money either", async () => {
    const { db, shop, staffId, bookingId, now } = await context();
    await markBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now });
    const before = await moneyRowCounts(db);

    expect(
      await undoBookingNoShow(db, { shopId: shop.id, bookingId, recordedByPersonId: staffId, now }),
    ).toMatchObject({ ok: true });

    expect(await moneyRowCounts(db)).toEqual(before);
  });

  /** Not found: a refusal on the merits would confirm to one shop that a seat exists at another. */
  it("never reaches across shops either", async () => {
    const { db, shop, staffId, now } = await context();
    const { seat: theirSeat } = await otherTenant(db, now, "other-reef-no-show-undo");
    // Marked at their own counter, so a leak would be a *successful* undo
    // rather than the `not_marked` a plain booking would answer with.
    await db.update(bookings).set({ status: "no_show" }).where(eq(bookings.id, theirSeat.id));

    expect(
      await undoBookingNoShow(db, {
        shopId: shop.id,
        bookingId: theirSeat.id,
        recordedByPersonId: staffId,
        now,
      }),
    ).toEqual({ ok: false, reason: "not_found" });
    expect(await statusOf(db, theirSeat.id)).toBe("no_show");
    expect(
      await db
        .select({ code: activityEvents.code })
        .from(activityEvents)
        .where(eq(activityEvents.bookingId, theirSeat.id)),
    ).toHaveLength(0);
  });
});
