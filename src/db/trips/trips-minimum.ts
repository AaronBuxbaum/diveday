import {
  and,
  asc,
  count,
  eq,
  exists,
  gt,
  gte,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  sql,
} from "drizzle-orm";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import { bookingAddress } from "@/db/bookings/booking-address";
import { settleConfirmedPackageCoverage } from "@/db/bookings/bookings";
import { lockSeatsInOrder } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { flushUrgentCrewNotices, recordCrewRunningChange } from "@/db/crew-and-boats/crew-notices";
import { releaseUnclaimedGearReservationsForTrips } from "@/db/gear/gear";
import { resetReturnedTripCreditForReopenedBooking } from "@/db/money/trip-credit-release";
import { calledOffBySystem, recordSystemTripActivity } from "@/db/platform/operations";
import { asBoolean } from "@/db/platform/sql-values";
import {
  bookings,
  notificationDeliveries,
  people,
  shops,
  type Trip,
  tripScheduleDays,
  tripsWithDeleted,
} from "@/db/schema";
import type { CalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { effectiveMinimum, MINIMUM_SEATS_DECISION_HOURS_DEFAULT } from "@/lib/trips/minimum-seats";
import { lockTripRevisionNotificationFence } from "./trip-revision-notification-fence";
import {
  boatCertifiedPassengers,
  firstYardDayOn,
  heldSeatCounts,
  seatNotCancelled,
  tripSellableSeatsSql,
} from "./trips-queries";

/**
 * The minimum-head-count sweep: cancel every departure whose decision moment
 * has passed while it is still short (src/lib/trips/minimum-seats.ts).
 *
 * One pass, cross-shop, run as the `minimum-seats` scan of the shop tick
 * (`src/features/platform/shop-tick`). It is the
 * half of the feature a shop is actually buying — a minimum nobody enforces is
 * the sticky note the shop already had — and it is deliberately the *only*
 * thing that cancels for a minimum. Staff keep their ordinary cancel button,
 * and reinstating a swept departure is the same ordinary reinstate: nothing
 * here re-cancels a trip a human has put back, because putting it back clears
 * the minimum (see `reinstateTripAction`).
 */

/**
 * How many departures one pass will cancel. Far above any real day — a shop
 * running a hundred short departures into one deadline has a scheduling
 * problem, not a sweep problem — and low enough that a runaway can never turn
 * one cron tick into an unbounded write. A pass that hits it says so in its
 * result rather than reporting a clean run (same rule as the series roll's
 * `deferred`).
 */
const MINIMUM_SEATS_SWEEP_LIMIT = 200;

export type SweptDeparture = {
  tripId: string;
  shopId: string;
  shopName: string;
  shopSlug: string;
  shopTimezone: string;
  shopDefaultLocale: string | null;
  title: string;
  startsAt: Date;
  minimum: number;
  booked: number;
};

const SWEPT_COLUMNS = {
  tripId: tripsWithDeleted.id,
  shopId: tripsWithDeleted.shopId,
  shopName: shops.name,
  shopSlug: shops.slug,
  shopTimezone: shops.timezone,
  shopDefaultLocale: shops.defaultLocale,
  title: tripsWithDeleted.title,
  startsAt: tripsWithDeleted.startsAt,
  capacity: tripSellableSeatsSql(tripsWithDeleted),
  minimumBookings: tripsWithDeleted.minimumBookings,
  minimumDecisionHours: tripsWithDeleted.minimumDecisionHours,
  booked: count(bookings.id),
};

type SweptRow = Omit<SweptDeparture, "minimum"> &
  Pick<Trip, "capacity" | "minimumBookings" | "minimumDecisionHours">;

function sweptDeparture(row: SweptRow): SweptDeparture[] {
  const minimum = effectiveMinimum(
    {
      minimumBookings: row.minimumBookings,
      minimumDecisionHours: row.minimumDecisionHours,
    },
    row.capacity,
  );
  if (minimum === null) return [];
  return [
    {
      tripId: row.tripId,
      shopId: row.shopId,
      shopName: row.shopName,
      shopSlug: row.shopSlug,
      shopTimezone: row.shopTimezone,
      shopDefaultLocale: row.shopDefaultLocale,
      title: row.title,
      startsAt: row.startsAt,
      minimum,
      booked: row.booked,
    },
  ];
}

export type MinimumSeatsSweepResult = {
  /** Departures the pass considered — short, past their moment, still scheduled. */
  considered: number;
  cancelled: SweptDeparture[];
  /** Left for the next pass because this one hit `MINIMUM_SEATS_SWEEP_LIMIT`. */
  deferred: number;
};

/**
 * Every scheduled departure that names a minimum, has not left, and whose
 * decision moment is at or behind `now` — with its live booked count.
 *
 * The deadline is computed in SQL rather than read from a stored column so
 * moving a departure moves its deadline with it: the window is "hours before
 * this trip leaves", and a trip slid two days later has genuinely not reached
 * its moment yet. `coalesce` supplies the default window, matching
 * `minimumSeatsDecisionAt` — the two definitions are asserted against each
 * other in this file's tests rather than merely written to look alike.
 */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function listDeparturesAwaitingMinimumDecision(
  db: AppDb,
  { now = nowDate(), limit = MINIMUM_SEATS_SWEEP_LIMIT }: { now?: Date; limit?: number } = {},
): Promise<SweptDeparture[]> {
  const rows = await db
    .select(SWEPT_COLUMNS)
    .from(tripsWithDeleted)
    .innerJoin(shops, eq(shops.id, tripsWithDeleted.shopId))
    .leftJoin(bookings, and(eq(bookings.tripId, tripsWithDeleted.id), seatNotCancelled))
    .where(
      and(
        and(
          eq(tripsWithDeleted.status, "scheduled"),
          isNotNull(tripsWithDeleted.minimumBookings),
          // Not yet departed. A trip that already left is not a decision anybody
          // can still make, and cancelling one would rewrite a day that happened.
          sql`${tripsWithDeleted.startsAt} > ${now}`,
          lte(
            sql`${tripsWithDeleted.startsAt} - make_interval(hours => coalesce(${tripsWithDeleted.minimumDecisionHours}, ${MINIMUM_SEATS_DECISION_HOURS_DEFAULT}))`,
            now,
          ),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id, shops.id)
    // **Short, in SQL.** The below-minimum test has to run before `limit`, not
    // after it: filtering in TypeScript meant the cap counted departures that
    // had already filled, so a shop whose first 200 due departures all made
    // their numbers would have the 201st — a genuinely short one — silently
    // skipped, and `deferred` would report 0 while doing it. `least(...)` is
    // `effectiveMinimum`'s clamp said in SQL; the two are asserted against each
    // other in this file's tests.
    .having(
      sql`count(${bookings.id}) < least(${tripsWithDeleted.minimumBookings}, ${tripSellableSeatsSql(tripsWithDeleted)})`,
    )
    // Oldest deadline first, so a capped pass always clears the departures
    // whose divers have been waiting longest for an answer.
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id))
    .limit(limit + 1);

  return rows.flatMap((row) => sweptDeparture(row).filter((due) => due.booked < due.minimum));
}

/**
 * Cancel them. Returns what was cancelled so the caller can tell the divers —
 * the notification is the caller's job, not this function's, for the same
 * reason `bookSpot` does not send the confirmation: a write that also sends
 * mail cannot be tested, retried, or reasoned about as one thing.
 *
 * **The whole rule rides on the `UPDATE` itself.** Every reason not to cancel
 * — the departure is no longer scheduled, its minimum has been cleared, a seat
 * sold that saves it — is a `WHERE` clause here rather than a check performed
 * before the write, so there is no window between deciding and doing. The
 * three races that closes are all real and all lose a shop something:
 *
 *  - **A seat sells.** The subquery counts active bookings inside the same
 *    statement, so a booking that commits first makes this a no-op rather than
 *    cancelling a departure that had just made its numbers.
 *  - **Staff cancel by hand.** `status = 'scheduled'` makes it a no-op.
 *  - **Staff reinstate.** Reinstating clears the minimum in the same statement
 *    that sets the status (`reinstateTripAction`), and `minimum_bookings is not
 *    null` here means a pass already in flight cannot cancel it straight back
 *    out from under them.
 *
 * This is deliberately *not* a `SELECT … FOR UPDATE` around a read-then-write:
 * that would need the booking path to take the same lock to mean anything, and
 * putting a new lock on `bookSpot` — the money- and capacity-critical
 * transaction — to protect a once-an-hour sweep is the wrong trade. One
 * conditional statement needs no lock at all.
 */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function cancelDeparturesBelowMinimum(
  db: AppDb,
  { now = nowDate(), limit = MINIMUM_SEATS_SWEEP_LIMIT }: { now?: Date; limit?: number } = {},
): Promise<MinimumSeatsSweepResult> {
  const due = await listDeparturesAwaitingMinimumDecision(db, { now, limit });
  const deferred = Math.max(0, due.length - limit);
  const considered = due.length - deferred;
  const cancelled: SweptDeparture[] = [];

  for (const departure of due.slice(0, limit)) {
    // One transaction per departure: the stamp and the gear release land
    // together, and the conditional `where` keeps its concurrency guarantee.
    const row = await db.transaction(async (tx) => {
      // Serialize this status write with reschedule dispatch before its UPDATE
      // takes the trip row lock. Each trip has its own transaction, so the
      // sweep never holds multiple trip fences or acquires them out of order.
      await lockTripRevisionNotificationFence(
        tx,
        departure.shopId,
        departure.tripId,
        "revision-write",
      );
      const [updated] = await tx
        .update(tripsWithDeleted)
        // Stamped inline rather than routed through `setTripStatus`: the guard in
        // the `where` below (still scheduled, still short of its minimum) is what
        // makes this sweep safe to run concurrently, and a two-step read-then-set
        // through that seam would lose it. The stamp itself is the same act.
        .set({
          status: "cancelled",
          cancelledAt: now,
        })
        .where(
          and(
            eq(tripsWithDeleted.id, departure.tripId),
            eq(tripsWithDeleted.status, "scheduled"),
            isNotNull(tripsWithDeleted.minimumBookings),
            sql`(
              select count(*) from ${bookings}
              where ${bookings.tripId} = ${tripsWithDeleted.id} and ${bookings.status} <> 'cancelled'
            ) < least(${tripsWithDeleted.minimumBookings}, ${tripSellableSeatsSql(tripsWithDeleted)})`,
          ),
        )
        .returning({ id: tripsWithDeleted.id });
      if (updated) {
        // The cancelled departure keeps its bookings, so the booking cascade
        // never frees the gear reserved against it.
        await releaseUnclaimedGearReservationsForTrips(tx, {
          shopId: departure.shopId,
          tripIds: [updated.id],
        });
        // Its crew hear it is off (ADR 20261009-crew-hear-about-their-boats).
        await recordCrewRunningChange(tx, {
          shopId: departure.shopId,
          tripIds: [updated.id],
          change: "called_off",
          actorPersonId: null,
          now,
        });
        // And the staff trail says the system did it, and why.
        await recordSystemTripActivity(tx, {
          shopId: departure.shopId,
          tripId: updated.id,
          reason: "minimum_not_met",
          now,
        });
      }
      return updated;
    });
    if (row) {
      cancelled.push(departure);
      await flushUrgentCrewNotices(db, { shopId: departure.shopId, tripIds: [row.id], now });
      await publishManifestEvent(db, departure.shopId, row.id);
    }
  }

  return { considered, cancelled, deferred };
}

/** A try at telling this seat since the departure's current call-off; an earlier call-off's does not count. */
function toldSinceCallOff(db: DbExecutor, channel: "email" | "text") {
  return db
    .select({ id: notificationDeliveries.id })
    .from(notificationDeliveries)
    .where(
      and(
        eq(notificationDeliveries.bookingId, bookings.id),
        eq(notificationDeliveries.kind, "trip_minimum_not_met"),
        channel === "email"
          ? eq(notificationDeliveries.channel, "email")
          : ne(notificationDeliveries.channel, "email"),
        gte(notificationDeliveries.attemptedAt, tripsWithDeleted.cancelledAt),
      ),
    );
}

/**
 * Departures the sweep called off with a seat still untold, read from the record so a pass that
 * died part way is finished by the next. The system's own line, stamped with the call-off's
 * time, tells them from a staff cancel.
 */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function listUntoldMinimumCallOffs(
  db: AppDb,
  { now, limit = MINIMUM_SEATS_SWEEP_LIMIT }: { now: Date; limit?: number },
): Promise<SweptDeparture[]> {
  const rows = await db
    .select(SWEPT_COLUMNS)
    .from(tripsWithDeleted)
    .innerJoin(shops, eq(shops.id, tripsWithDeleted.shopId))
    .leftJoin(bookings, and(eq(bookings.tripId, tripsWithDeleted.id), seatNotCancelled))
    .where(
      and(
        eq(tripsWithDeleted.status, "cancelled"),
        isNull(tripsWithDeleted.deletedAt),
        gt(tripsWithDeleted.startsAt, now),
        calledOffBySystem(db, "minimum_not_met"),
        exists(
          db
            .select({ id: bookings.id })
            .from(bookings)
            .innerJoin(people, eq(people.id, bookings.personId))
            .where(
              and(
                eq(bookings.tripId, tripsWithDeleted.id),
                seatNotCancelled,
                notExists(toldSinceCallOff(db, "email")),
              ),
            ),
        ),
      ),
    )
    .groupBy(tripsWithDeleted.id, shops.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id))
    .limit(limit);
  return rows.flatMap(sweptDeparture);
}

/** Who a called-off departure still has to tell, and whether their phone already heard. */
export async function listMinimumNotMetRecipients(db: AppDb, shopId: string, tripId: string) {
  return db
    .select({
      texted: sql`${exists(toldSinceCallOff(db, "text"))}`.mapWith(asBoolean),
      bookingId: bookings.id,
      email: bookingAddress(people),
      phone: people.phone,
      fullName: people.fullName,
      personLocale: people.locale,
    })
    .from(bookings)
    .innerJoin(people, eq(people.id, bookings.personId))
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(bookings.tripId, tripId),
        isNull(tripsWithDeleted.deletedAt),
        seatNotCancelled,
        notExists(toldSinceCallOff(db, "email")),
      ),
    );
}

/**
 * **The one way a called-off departure goes back on the board**: put it back
 * **and** spend its minimum, in one statement, unless its hull is in the yard
 * on a day it holds it, or is certified for fewer passengers than it has sold.
 *
 * Reinstating *is* the shop saying "run it anyway", so the promise the minimum
 * encoded is over — without clearing it the next shop tick would cancel the
 * trip again and the shop would be arguing with a cron job.
 *
 * The two writes are one `UPDATE` rather than a status flip followed by a
 * clear, because between those two statements the departure is `scheduled`
 * with its minimum still set and still short — which is precisely what the
 * sweep looks for. A pass landing in that gap would cancel the trip a staffer
 * had just reinstated, and the clear would then arrive to tidy up a departure
 * that was cancelled again.
 */
export async function reinstateTrip(
  db: AppDb,
  { shopId, tripId, actorPersonId }: ReinstateTripInput,
): Promise<ReinstateTripOutcome> {
  const now = nowDate();
  return db.transaction(async (tx) => {
    await lockTripRevisionNotificationFence(tx, shopId, tripId, "revision-write");
    const [existing] = await tx
      .select({ trip: tripsWithDeleted, timeZone: shops.timezone })
      .from(tripsWithDeleted)
      .innerJoin(shops, eq(shops.id, tripsWithDeleted.shopId))
      .where(
        and(
          eq(tripsWithDeleted.id, tripId),
          eq(tripsWithDeleted.shopId, shopId),
          isNull(tripsWithDeleted.deletedAt),
        ),
      )
      .limit(1)
      .for("no key update", { of: tripsWithDeleted });
    if (!existing) return { ok: false, reason: "not_found" };
    // A second tap, or a stale tab, on a departure already back: nothing to
    // do, and its minimum stays the one the shop set since.
    if (existing.trip.status === "scheduled") return { ok: true, trip: existing.trip };
    // **A hull in the yard sails nothing**: a departure called
    // off for weather, then a repair window set on its boat, comes back only
    // once the desk moves it or swaps the hull. Every day it holds the hull,
    // each meeting day or its own span, read under the window's share lock.
    const meetingDays = await tx
      .select({ startsAt: tripScheduleDays.startsAt, endsAt: tripScheduleDays.endsAt })
      .from(tripScheduleDays)
      .where(eq(tripScheduleDays.tripId, tripId));
    const yardDay = await firstYardDayOn(
      tx,
      shopId,
      existing.trip.boatId,
      meetingDays.length > 0 ? meetingDays : [existing.trip],
      existing.timeZone,
    );
    if (yardDay) return { ok: false, reason: "boat_out_of_service", on: yardDay };
    const certified = await boatCertifiedPassengers(tx, shopId, existing.trip.boatId);
    const { aboard } = await heldSeatCounts(tx, shopId, tripId, { awaited: false });
    if (certified !== null && aboard > certified) {
      return { ok: false, reason: "over_certificate", over: aboard - certified };
    }
    const [trip] = await tx
      .update(tripsWithDeleted)
      // The call-off date goes with the call-off: a sailing departure that kept
      // it would tell the owed-refund queue it was owed since then.
      .set({
        status: "scheduled",
        cancelledAt: null,
        backOnUntoldAt: now,
        minimumBookings: null,
        minimumDecisionHours: null,
      })
      .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)))
      .returning();
    if (trip) {
      // The seats sail again, so credit the call-off returned can be spent on them again. A seat
      // the diver cancelled keeps its own cancel's story.
      const seats = await tx
        .select({
          id: bookings.id,
          personId: bookings.personId,
          identityUnconfirmedAt: bookings.identityUnconfirmedAt,
        })
        .from(bookings)
        .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, tripId), seatNotCancelled));
      await lockSeatsInOrder(
        tx,
        seats.map((seat) => seat.id),
      );
      for (const seat of seats) {
        await resetReturnedTripCreditForReopenedBooking(tx, shopId, seat.id);
        if (seat.identityUnconfirmedAt) continue;
        await settleConfirmedPackageCoverage(tx, {
          shopId,
          personId: seat.personId,
          bookingId: seat.id,
          calledOffAt: existing.trip.cancelledAt,
        });
      }
      await recordCrewRunningChange(tx, {
        shopId,
        tripIds: [tripId],
        change: "back_on",
        actorPersonId,
        now,
      });
    }
    return trip ? { ok: true, trip } : { ok: false, reason: "not_found" };
  });
}

type ReinstateTripInput = { shopId: string; tripId: string; actorPersonId: string | null };

/** What {@link reinstateTrip} did: the departure is back, or why it is not. */
export type ReinstateTripOutcome =
  | { ok: true; trip: Trip }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "boat_out_of_service"; on: CalendarDate }
  | { ok: false; reason: "over_certificate"; over: number };
