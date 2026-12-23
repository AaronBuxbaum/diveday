import { and, asc, count, countDistinct, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { cache } from "react";
import { canPerson } from "@/db/accounts/authz";
import type { AppDb, DbExecutor } from "@/db/client";
import { paymentsByBooking } from "@/db/money/payments";
import { queryAll } from "@/db/platform/query-helpers";
import { asBoolean, asInteger } from "@/db/platform/sql-values";
import type { BlowoutCause, BlowoutMessageStatus, PaymentStatus } from "@/db/schema";
import {
  bookingPaymentEvents,
  bookingPayments,
  bookings,
  disruptionRecoveryEvents,
  includingRemoved,
  peopleWithRemoved,
  tripAssignments,
  tripBlowoutDivers,
  tripBlowouts,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { listNonBoatOfferOptions } from "@/db/trips/blowout-alternatives";
import { readRecoveryActivities } from "@/db/trips/recovery-activities";
import { listStaff } from "@/db/trips/trips-crew-reads";
import { getTripRoster } from "@/db/trips/trips-manifest";
import { seatHeld, seatNotCancelled } from "@/db/trips/trips-queries";
import { rollCallStartedOn } from "@/db/trips/trips-record";
import { getTripWithBooked } from "@/db/trips/trips-record-reads";
import { nowDate } from "@/lib/time/clock";
import { dayBlowoutCallable } from "@/lib/trips/day-blowout";
import type { RecoveryEvent } from "@/lib/trips/disruption-recovery";

/** The day review reads its departures and optional offers through one surface reader. */
export async function getDayBlowoutPage(
  db: AppDb,
  shopId: string,
  input: {
    bounds: { from: Date; to: Date };
    submitted: readonly string[];
    reviewing: boolean;
    now: Date;
  },
) {
  const departures = await listDayBlowoutDepartures(db, shopId, input.bounds);
  const reviewed = input.reviewing
    ? dayBlowoutCallable(departures, input.submitted, input.now).callable
    : [];
  const nonBoatOffers = reviewed.length
    ? await listNonBoatOfferOptions(db, shopId, input.now, reviewed)
    : [];
  return { departures, nonBoatOffers };
}

/** One departure of a shop day, as the day call's page lists it. */
export type DayBlowoutDepartureRow = {
  id: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  status: "scheduled" | "cancelled";
  /** Seats held by anybody (divers, snorkelers, riders), canceled ones excluded. */
  booked: number;
  calledOff: boolean;
  /** Anybody has a boarding or roll-call event on it: it is underway. */
  rollCallStarted: boolean;
  /** A called departure's diver messages still pending, sending or failed: resume it. */
  unsent: number;
  /** Who is crewing it, by name. */
  crew: string[];
};

/** Every live departure leaving inside `[from, to)`, with who is on it. */
export async function listDayBlowoutDepartures(
  db: DbExecutor,
  shopId: string,
  bounds: { from: Date; to: Date },
): Promise<DayBlowoutDepartureRow[]> {
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      title: tripsWithDeleted.title,
      startsAt: tripsWithDeleted.startsAt,
      endsAt: tripsWithDeleted.endsAt,
      status: tripsWithDeleted.status,
      booked: count(bookings.id),
      calledOff:
        sql`exists (select 1 from ${tripBlowouts} where ${tripBlowouts.tripId} = ${tripsWithDeleted.id} and ${tripBlowouts.shopId} = ${shopId})`.mapWith(
          asBoolean,
        ),
      rollCallStarted: rollCallStartedOn(tripsWithDeleted.id),
      unsent:
        sql`(select count(*) from ${tripBlowoutDivers} inner join ${tripBlowouts} on ${tripBlowouts.id} = ${tripBlowoutDivers.blowoutId} where ${tripBlowouts.tripId} = ${tripsWithDeleted.id} and ${tripBlowouts.shopId} = ${shopId} and ${tripBlowoutDivers.messageStatus} in ('pending', 'sending', 'failed'))`.mapWith(
          asInteger,
        ),
    })
    .from(tripsWithDeleted)
    .leftJoin(
      bookings,
      and(eq(bookings.tripId, tripsWithDeleted.id), eq(bookings.shopId, shopId), seatNotCancelled),
    )
    .where(
      and(
        and(
          eq(tripsWithDeleted.shopId, shopId),
          gte(tripsWithDeleted.startsAt, bounds.from),
          lt(tripsWithDeleted.startsAt, bounds.to),
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id)
    .orderBy(asc(tripsWithDeleted.startsAt), asc(tripsWithDeleted.title), asc(tripsWithDeleted.id));
  if (rows.length === 0) return [];
  const crewRows = await db
    .select({ tripId: tripAssignments.tripId, fullName: peopleWithRemoved.fullName })
    .from(tripAssignments)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripAssignments.personId),
    )
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        inArray(
          tripAssignments.tripId,
          rows.map((row) => row.id),
        ),
      ),
    )
    .orderBy(asc(peopleWithRemoved.fullName), asc(peopleWithRemoved.id));
  return rows.map((row) => ({
    ...row,
    crew: crewRows.filter((crew) => crew.tripId === row.id).map((crew) => crew.fullName),
  }));
}

export type BlowoutDiverState = {
  id: string;
  bookingId: string;
  personId: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  messageStatus: BlowoutMessageStatus;
  notifiedAt: Date | null;
  /** When the call also went by text; null when it did not (notifications-01). */
  textedAt: Date | null;
  paymentStatus: PaymentStatus | null;
  paidOnlyExtras: boolean;
  /** The alternatives this diver's message carried, resolved to display facts. */
  offeredTrips: { id: string; title: string; startsAt: Date }[];
  /** Explicitly linked recovery booking, still active on an upcoming departure. */
  rebooked: boolean;
  recoveryEvents: RecoveryEvent[];
  recoveryBookings: { id: string; title: string; startsAt: Date }[];
  recoveryActors: Record<string, string>;
  replacementBookingId: string | null;
  canRecordRecovery: boolean;
};

export type TripBlowoutRecord = {
  id: string;
  calledAt: Date;
  cause: BlowoutCause;
  calledByName: string | null;
  divers: BlowoutDiverState[];
};

/**
 * The cascade record a staff surface renders: who was in the blast, what each
 * diver's message did, their money position, and — live, not snapshotted —
 * whether staff explicitly linked an existing replacement booking. Delivery,
 * payment and recovery remain separate facts; unrelated seats resolve nothing.
 */
export async function getTripBlowout(
  db: DbExecutor,
  shopId: string,
  tripId: string,
  now = nowDate(),
): Promise<TripBlowoutRecord | null> {
  const [blowout] = await db
    .select({ blowout: tripBlowouts, calledBy: peopleWithRemoved })
    .from(tripBlowouts)
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      eq(peopleWithRemoved.id, tripBlowouts.calledByPersonId),
    )
    .where(and(eq(tripBlowouts.tripId, tripId), eq(tripBlowouts.shopId, shopId)))
    .limit(1);
  if (!blowout) return null;

  const rows = await db
    .select({ diver: tripBlowoutDivers, person: peopleWithRemoved, source: bookings })
    .from(tripBlowoutDivers)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, tripBlowoutDivers.personId),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .innerJoin(
      bookings,
      and(eq(bookings.id, tripBlowoutDivers.bookingId), eq(bookings.shopId, shopId)),
    )
    .where(
      and(
        eq(tripBlowoutDivers.blowoutId, blowout.blowout.id),
        eq(tripBlowoutDivers.shopId, shopId),
      ),
    )
    .orderBy(peopleWithRemoved.fullName);

  const offeredIds = [...new Set(rows.flatMap((row) => row.diver.offeredTripIds))];
  const offeredTrips = offeredIds.length
    ? await db
        .select({ id: trips.id, title: trips.title, startsAt: trips.startsAt })
        .from(trips)
        .where(and(eq(trips.shopId, shopId), inArray(trips.id, offeredIds)))
    : [];
  const offeredById = new Map(offeredTrips.map((trip) => [trip.id, trip]));

  const personIds = rows.map((row) => row.diver.personId);
  const recoveryBookings = personIds.length
    ? await db
        .select({
          id: bookings.id,
          personId: bookings.personId,
          title: trips.title,
          startsAt: trips.startsAt,
        })
        .from(bookings)
        .innerJoin(trips, eq(trips.id, bookings.tripId))
        .where(
          and(
            eq(bookings.shopId, shopId),
            eq(trips.shopId, shopId),
            inArray(bookings.personId, personIds),
            seatHeld,
            isNull(bookings.identityUnconfirmedAt),
            ne(trips.id, tripId),
            eq(trips.status, "scheduled"),
          ),
        )
        .orderBy(asc(trips.startsAt), asc(trips.title), asc(bookings.id))
    : [];
  const recoveryEvents = rows.length
    ? (
        await db
          .select()
          .from(disruptionRecoveryEvents)
          .where(
            and(
              eq(disruptionRecoveryEvents.shopId, shopId),
              inArray(
                disruptionRecoveryEvents.blowoutDiverId,
                rows.map((row) => row.diver.id),
              ),
            ),
          )
          .orderBy(asc(disruptionRecoveryEvents.seq))
      ).map((event) => ({
        ...event,
        attemptId: event.id,
        recordedAt: event.recordedAt.toISOString(),
      }))
    : [];
  const eventsFor = (id: string) => recoveryEvents.filter((event) => event.blowoutDiverId === id);
  const actorIds = [...new Set(recoveryEvents.map((event) => event.actorPersonId))];
  const actors = actorIds.length
    ? await db
        .select({ id: peopleWithRemoved.id, name: peopleWithRemoved.fullName })
        .from(includingRemoved(peopleWithRemoved))
        .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, actorIds)))
    : [];
  const recoveryActors = Object.fromEntries(actors.map((actor) => [actor.id, actor.name]));
  const payments = await paymentsByBooking(
    db,
    shopId,
    rows.map((row) => row.diver.bookingId),
  );

  return {
    id: blowout.blowout.id,
    calledAt: blowout.blowout.calledAt,
    cause: blowout.blowout.cause,
    calledByName: blowout.calledBy?.fullName ?? null,
    divers: rows.map((row) => ({
      id: row.diver.id,
      bookingId: row.diver.bookingId,
      personId: row.diver.personId,
      fullName: row.person.fullName,
      email: row.person.email,
      phone: row.person.phone,
      messageStatus: row.diver.messageStatus,
      notifiedAt: row.diver.notifiedAt,
      textedAt: row.diver.textedAt,
      paymentStatus: payments.get(row.diver.bookingId)?.status ?? null,
      paidOnlyExtras: payments.get(row.diver.bookingId)?.paidOnlyExtras ?? false,
      offeredTrips: row.diver.offeredTripIds.flatMap((id) => {
        const trip = offeredById.get(id);
        return trip ? [trip] : [];
      }),
      recoveryEvents: eventsFor(row.diver.id),
      recoveryBookings: recoveryBookings.filter(
        (booking) =>
          booking.personId === row.diver.personId &&
          booking.startsAt > now &&
          row.source.personId === row.diver.personId &&
          row.source.identityUnconfirmedAt === null &&
          row.person.deletedAt === null,
      ),
      recoveryActors,
      replacementBookingId: eventsFor(row.diver.id).at(-1)?.replacementBookingId ?? null,
      canRecordRecovery: row.person.deletedAt === null,
      rebooked:
        row.person.deletedAt === null &&
        row.source.personId === row.diver.personId &&
        row.source.identityUnconfirmedAt === null &&
        eventsFor(row.diver.id).at(-1)?.outcome === "rebooked" &&
        recoveryBookings.some(
          (booking) =>
            booking.id === eventsFor(row.diver.id).at(-1)?.replacementBookingId &&
            booking.personId === row.diver.personId,
        ),
    })),
  };
}

/**
 * Why this trip's cascade was called, or null when it has none — the trip
 * page's link cue, and the word on it.
 */
export async function tripBlowoutCause(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<BlowoutCause | null> {
  const [row] = await db
    .select({ cause: tripBlowouts.cause })
    .from(tripBlowouts)
    .where(and(eq(tripBlowouts.tripId, tripId), eq(tripBlowouts.shopId, shopId)))
    .limit(1);
  return row?.cause ?? null;
}

/** What the weather called off in a window, for Reports. */
export type WeatherCalls = {
  /** Departures the weather called off. */
  departures: number;
  /** Shop-local days with at least one of them. */
  days: number;
  /** Divers who held a seat on them when the call was made. */
  divers: number;
  /** What went back to those divers' cards, in minor units. */
  refundedCents: number;
  /** Of those divers, how many booked another departure after the call. */
  moved: number;
};

function moneyReturnedPerSeat(db: DbExecutor, shopId: string) {
  const step = db
    .select({
      bookingId: bookingPaymentEvents.bookingId,
      status: bookingPaymentEvents.status,
      operation: bookingPaymentEvents.operation,
      heldCents: sql`coalesce(${bookingPaymentEvents.amountCents}, 0)`
        .mapWith(asInteger)
        .as("held_cents"),
      heldBeforeCents:
        sql`coalesce(lag(${bookingPaymentEvents.amountCents}) over (partition by ${bookingPaymentEvents.bookingId} order by ${bookingPaymentEvents.occurredAt}, ${bookingPaymentEvents.seq}), 0)`
          .mapWith(asInteger)
          .as("held_before_cents"),
    })
    .from(bookingPaymentEvents)
    .where(eq(bookingPaymentEvents.shopId, shopId))
    .as("payment_step");
  return db
    .select({
      bookingId: step.bookingId,
      returnedCents: sql`sum(case
        when ${step.status} in ('refunded', 'partly_refunded') then greatest(0, ${step.heldBeforeCents} - ${step.heldCents})
        when ${step.operation} = 'refund_failed' then -greatest(0, ${step.heldCents} - ${step.heldBeforeCents})
        else 0 end)`
        .mapWith(asInteger)
        .as("returned_cents"),
    })
    .from(step)
    .groupBy(step.bookingId)
    .as("seat_returns");
}

/**
 * **The weather's share of a month or a year**: every
 * blow-out whose cause is the weather (`run_ended` is a schedule decision, not
 * a weather day) on a departure that was due to leave in `[startUtc, endUtc)`,
 * anchored like every other Reports figure to the departure, not to the call.
 *
 * Only departures still called off count: one reinstated and sailed is not
 * the weather's (dive-domain review F2). `days` is shop-local days with at
 * least one weather call, not days the whole fleet stayed in (N4: the words
 * say "days with a weather call").
 *
 * Divers are the cascade's own snapshot (`trip_blowout_divers`), so a booking
 * cancelled by the call still counts. "Refunded" is the money now standing as
 * refunded on those seats; "moved" is a diver who holds a live seat on
 * another departure with the shop, booked within 30 days of the call (N3), so
 * next season's booking is not this call's make-up dive. A walk-up who comes
 * back gets a fresh person row and is not counted: an undercount.
 */
export async function weatherCallsInWindow(
  db: DbExecutor,
  shopId: string,
  window: { startUtc: Date; endUtc: Date; timeZone: string },
): Promise<WeatherCalls> {
  const called = and(
    eq(tripBlowouts.shopId, shopId),
    eq(tripBlowouts.cause, "weather"),
    eq(tripsWithDeleted.shopId, shopId),
    // A call the shop took back and sailed keeps its blow-out row; it was not
    // a departure the weather took (dive-domain review F2).
    eq(tripsWithDeleted.status, "cancelled"),
    gte(tripsWithDeleted.startsAt, window.startUtc),
    lt(tripsWithDeleted.startsAt, window.endUtc),
  );
  const seatReturns = moneyReturnedPerSeat(db, shopId);
  const [departureRows, diverRows, refundRows, movedRows] = await queryAll(db, [
    () =>
      db
        .select({
          departures: count(tripBlowouts.id),
          days: sql`count(distinct to_char(${tripsWithDeleted.startsAt} at time zone ${window.timeZone}::text, 'YYYY-MM-DD'))`.mapWith(
            asInteger,
          ),
        })
        .from(tripBlowouts)
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripBlowouts.tripId))
        .where(and(called, isNull(tripsWithDeleted.deletedAt))),
    () =>
      db
        .select({ divers: count(tripBlowoutDivers.id) })
        .from(tripBlowoutDivers)
        .innerJoin(tripBlowouts, eq(tripBlowouts.id, tripBlowoutDivers.blowoutId))
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripBlowouts.tripId))
        .where(
          and(called, isNull(tripsWithDeleted.deletedAt), eq(tripBlowoutDivers.shopId, shopId)),
        ),
    () =>
      db
        .select({ cents: sql`coalesce(sum(${seatReturns.returnedCents}), 0)`.mapWith(asInteger) })
        .from(tripBlowoutDivers)
        .innerJoin(tripBlowouts, eq(tripBlowouts.id, tripBlowoutDivers.blowoutId))
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripBlowouts.tripId))
        .innerJoin(
          bookingPayments,
          and(
            eq(bookingPayments.bookingId, tripBlowoutDivers.bookingId),
            eq(bookingPayments.shopId, shopId),
            eq(bookingPayments.status, "refunded"),
          ),
        )
        .innerJoin(seatReturns, eq(seatReturns.bookingId, tripBlowoutDivers.bookingId))
        .where(
          and(called, isNull(tripsWithDeleted.deletedAt), eq(tripBlowoutDivers.shopId, shopId)),
        ),
    () =>
      db
        .select({ moved: countDistinct(tripBlowoutDivers.id) })
        .from(tripBlowoutDivers)
        .innerJoin(tripBlowouts, eq(tripBlowouts.id, tripBlowoutDivers.blowoutId))
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripBlowouts.tripId))
        .innerJoin(
          bookings,
          and(
            eq(bookings.personId, tripBlowoutDivers.personId),
            eq(bookings.shopId, shopId),
            ne(bookings.tripId, tripBlowouts.tripId),
            seatNotCancelled,
            gte(bookings.createdAt, tripBlowouts.calledAt),
            lt(bookings.createdAt, sql`${tripBlowouts.calledAt} + interval '30 days'`),
          ),
        )
        .where(
          and(called, isNull(tripsWithDeleted.deletedAt), eq(tripBlowoutDivers.shopId, shopId)),
        ),
  ]);
  return {
    departures: departureRows[0]?.departures ?? 0,
    days: departureRows[0]?.days ?? 0,
    divers: diverRows[0]?.divers ?? 0,
    refundedCents: refundRows[0]?.cents ?? 0,
    moved: movedRows[0]?.moved ?? 0,
  };
}

/** One read per request: the blow-out page's tab title and its body ask for the same record. */
export const readTripBlowout = cache(getTripBlowout);

/**
 * **The blow-out page** in one call: the departure, its blow-out
 * record if one was called, and what this staffer may do there (call the whole
 * day off; release refunds). Before the call the page is the confirmation, so
 * only then is the roster read (empty after it). `null` when the departure is
 * not this shop's.
 */
export async function getBlowoutPage(
  db: AppDb,
  { shopId, tripId, personId }: { shopId: string; tripId: string; personId: string },
) {
  const [trip, blowout, callDay, refund] = await Promise.all([
    getTripWithBooked(db, shopId, tripId),
    readTripBlowout(db, shopId, tripId),
    canPerson(db, shopId, personId, "callDayBlowout"),
    canPerson(db, shopId, personId, "refund"),
  ]);
  if (!trip) return null;
  const [roster, nonBoatOffers] = blowout
    ? [[], []]
    : await Promise.all([
        getTripRoster(db, shopId, tripId),
        listNonBoatOfferOptions(db, shopId, nowDate(), [tripId]),
      ]);
  const classroomActivities = blowout ? await readRecoveryActivities(db, shopId, blowout.id) : [];
  const classroomCoordinators = blowout ? await listStaff(db, shopId) : [];
  return {
    trip,
    blowout,
    roster,
    nonBoatOffers,
    classroomActivities,
    classroomCoordinators,
    can: { callDay, refund },
  };
}
