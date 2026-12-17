import { and, asc, countDistinct, eq, gt, inArray, isNull, lt, ne } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { countOpenTripGearReservations } from "@/db/gear/gear";
import { countTripOrders } from "@/db/money/orders";
import {
  boats,
  bookings,
  notificationDeliveries,
  type notificationKind,
  people,
  shops,
  tripAssignments,
  tripScheduleDays,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { tripHasFinalHome } from "@/db/trips/trip-editability";
import {
  boatMoveClashes,
  countRollCallEvidence,
  crewMoveConflicts,
  type DepartureWindow,
  getTripCrewIds,
  legWindow,
  proposedDepartureWindows,
  seatNotCancelled,
} from "@/db/trips/trips";

import {
  composeMovePreflight,
  type MovePreflight,
  type MoveTurnaround,
  turnaroundGapMinutes,
} from "./rules";

/** The move preview's facts, read through the real path's own readers (`countRollCallEvidence`, the gear predicate) so the preview cannot drift. Reads only. */
export async function getMovePreflight(
  db: AppDb,
  shopId: string,
  tripId: string,
  /** Omitted while the panel holds the departure's own time. The one time-dependent input: clashes are re-read per picked time, in one answer that cannot half-update. */
  target?: { startsAt: Date; timeZone: string },
): Promise<MovePreflight | null> {
  const [trip] = await db
    .select({ status: trips.status, cancellationWindowHours: trips.cancellationWindowHours })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  if (!trip) return null;

  const [toldSeats, gearReserved, paidOrders, rollCallEvidence, crew, boat, turnarounds] =
    await Promise.all([
      countToldSeats(db, shopId, tripId),
      countOpenTripGearReservations(db, shopId, tripId),
      countTripOrders(db, shopId, tripId, "paid"),
      countRollCallEvidence(db, shopId, tripId),
      target
        ? crewMoveConflicts(db, shopId, tripId, target.startsAt, target.timeZone)
        : { clashes: [], away: [] },
      target ? boatMoveClashes(db, shopId, tripId, target.startsAt, target.timeZone) : [],
      target ? moveTurnarounds(db, shopId, tripId, target.startsAt, target.timeZone) : [],
    ]);

  return composeMovePreflight({
    toldSeats,
    gearReserved,
    paidOrders,
    cancellationWindowHours: trip.cancellationWindowHours,
    rollCallEvidence,
    finished: await tripHasFinalHome(db, shopId, tripId),
    scheduled: trip.status === "scheduled",
    boatClashes: boat.map((row) => ({ boat: row.boatName, departure: row.otherTitle })),
    crewClashes: crew.clashes.map((row) => ({
      name: row.fullName,
      departure: row.otherTitle ?? "",
    })),
    crewAway: crew.away.map((row) => row.fullName),
    turnarounds,
  });
}

/** Live departures the proposed windows would sit closer to than `min_turnaround_minutes` without overlapping, same hull or shared crew in different places. Advice only; tenancy through `trips.shop_id` (and `people.shop_id`). */
async function moveTurnarounds(
  db: AppDb,
  shopId: string,
  tripId: string,
  newStartsAt: Date,
  timeZone: string,
): Promise<MoveTurnaround[]> {
  const [shop] = await db
    .select({ minTurnaroundMinutes: shops.minTurnaroundMinutes })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  const minGap = shop?.minTurnaroundMinutes ?? 0;
  if (minGap <= 0) return [];
  const proposed = await proposedDepartureWindows(db, shopId, tripId, newStartsAt, timeZone);
  if (!proposed || proposed.length === 0) return [];
  const [moving] = await db
    .select({
      boatId: trips.boatId,
      boatName: boats.name,
      meetingPointLabel: trips.meetingPointLabel,
      meetingPointAddress: trips.meetingPointAddress,
    })
    .from(trips)
    .leftJoin(boats, and(eq(boats.id, trips.boatId), eq(boats.shopId, shopId)))
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  if (!moving) return [];

  const gapMs = minGap * 60_000;
  const from = new Date(Math.min(...proposed.map((day) => day.startsAt.getTime())) - gapMs);
  const to = new Date(Math.max(...proposed.map((day) => day.endsAt.getTime())) + gapMs);
  const leg = legWindow(tripScheduleDays, tripsWithDeleted);
  const nearby = and(
    eq(tripsWithDeleted.shopId, shopId),
    eq(tripsWithDeleted.status, "scheduled"),
    ne(tripsWithDeleted.id, tripId),
    lt(leg.startsAt, to),
    gt(leg.endsAt, from),
  );

  const turnarounds: MoveTurnaround[] = [];

  if (moving.boatId && moving.boatName) {
    const rows = await db
      .select({
        otherTripId: tripsWithDeleted.id,
        title: tripsWithDeleted.title,
        legStartsAt: leg.startsAt.mapWith(tripsWithDeleted.startsAt),
        legEndsAt: leg.endsAt.mapWith(tripsWithDeleted.endsAt),
      })
      .from(tripsWithDeleted)
      .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, tripsWithDeleted.id))
      .where(
        and(isNull(tripsWithDeleted.deletedAt), nearby, eq(tripsWithDeleted.boatId, moving.boatId)),
      )
      .orderBy(
        asc(tripsWithDeleted.startsAt),
        asc(tripsWithDeleted.title),
        asc(tripsWithDeleted.id),
      );
    for (const other of groupLegs(rows, (row) => row.otherTripId)) {
      const minutes = turnaroundGapMinutes(proposed, other.legs, minGap);
      if (minutes !== null) {
        turnarounds.push({ kind: "boat", name: moving.boatName, departure: other.title, minutes });
      }
    }
  }

  const crewIds = await getTripCrewIds(db, shopId, tripId);
  if (crewIds.length > 0) {
    const rows = await db
      .select({
        personId: tripAssignments.personId,
        fullName: people.fullName,
        otherTripId: tripsWithDeleted.id,
        title: tripsWithDeleted.title,
        meetingPointLabel: tripsWithDeleted.meetingPointLabel,
        meetingPointAddress: tripsWithDeleted.meetingPointAddress,
        legStartsAt: leg.startsAt.mapWith(tripsWithDeleted.startsAt),
        legEndsAt: leg.endsAt.mapWith(tripsWithDeleted.endsAt),
      })
      .from(tripAssignments)
      .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripAssignments.tripId))
      .innerJoin(people, eq(people.id, tripAssignments.personId))
      .leftJoin(tripScheduleDays, eq(tripScheduleDays.tripId, tripsWithDeleted.id))
      .where(
        and(
          isNull(tripsWithDeleted.deletedAt),
          nearby,
          inArray(tripAssignments.personId, crewIds),
          eq(people.shopId, shopId),
        ),
      )
      .orderBy(
        asc(people.fullName),
        asc(tripsWithDeleted.startsAt),
        asc(tripsWithDeleted.title),
        asc(tripsWithDeleted.id),
      );
    for (const other of groupLegs(rows, (row) => `${row.personId}:${row.otherTripId}`)) {
      // A same-dock hand-off is the plan; only a different meeting point costs travel.
      if (sameMeetingPoint(moving, other.first)) continue;
      const minutes = turnaroundGapMinutes(proposed, other.legs, minGap);
      if (minutes !== null) {
        turnarounds.push({
          kind: "crew",
          name: other.first.fullName,
          departure: other.title,
          minutes,
        });
      }
    }
  }
  return turnarounds;
}

function groupLegs<Row extends { title: string; legStartsAt: Date; legEndsAt: Date }>(
  rows: readonly Row[],
  keyOf: (row: Row) => string,
): { title: string; first: Row; legs: DepartureWindow[] }[] {
  const grouped = new Map<string, { title: string; first: Row; legs: DepartureWindow[] }>();
  for (const row of rows) {
    const key = keyOf(row);
    const entry = grouped.get(key) ?? { title: row.title, first: row, legs: [] };
    entry.legs.push({ startsAt: row.legStartsAt, endsAt: row.legEndsAt });
    grouped.set(key, entry);
  }
  return [...grouped.values()];
}

type MeetingPointColumns = {
  meetingPointLabel: string | null;
  meetingPointAddress: string | null;
};

/** Both unset is the shop's own door. */
function sameMeetingPoint(a: MeetingPointColumns, b: MeetingPointColumns): boolean {
  const clean = (value: string | null) => value?.trim().toLowerCase() || null;
  return (
    clean(a.meetingPointLabel) === clean(b.meetingPointLabel) &&
    clean(a.meetingPointAddress) === clean(b.meetingPointAddress)
  );
}

type DeliveryKind = (typeof notificationKind.enumValues)[number];

/**
 * Messages whose body states the departure's date, the confirmation included (`bookingConfirmationEmail` prints it).
 * With {@link NOT_A_FUTURE_DATE_KINDS} the classification is total: a new kind fails a test instead of reading as "nobody was told".
 */
const TOLD_THE_DATE_KINDS: readonly DeliveryKind[] = [
  "booking_confirmation",
  "trip_reminder_7d",
  "trip_reminder_24h",
  "trip_rescheduled",
  "seat_text",
];

/** Deliveries that state no date a diver still plans around: administrative links, the handoff (it names an unbooked departure), and notices about something already over or gone. */
const NOT_A_FUTURE_DATE_KINDS: readonly DeliveryKind[] = [
  "waiver_request",
  "readiness_link",
  "booking_handoff",
  "trip_recap",
  "trip_blowout",
  "trip_minimum_not_met",
  "booking_cancelled",
];

export const DELIVERY_KIND_CLASSIFICATION = {
  toldTheDate: TOLD_THE_DATE_KINDS,
  notAFutureDate: NOT_A_FUTURE_DATE_KINDS,
} as const;

/** Seats already sent this date: the move sends each booked seat a reschedule notice (`trip-rescheduled.ts`). `countDistinct`, since deliveries are one row per send. */
async function countToldSeats(db: AppDb, shopId: string, tripId: string): Promise<number> {
  const [counted] = await db
    .select({ total: countDistinct(notificationDeliveries.bookingId) })
    .from(notificationDeliveries)
    .innerJoin(bookings, eq(bookings.id, notificationDeliveries.bookingId))
    .where(
      and(
        eq(notificationDeliveries.shopId, shopId),
        eq(bookings.tripId, tripId),
        seatNotCancelled,
        inArray(notificationDeliveries.kind, TOLD_THE_DATE_KINDS),
        eq(notificationDeliveries.status, "sent"),
        // A reminder an earlier move superseded told an older date.
        isNull(notificationDeliveries.supersededAt),
      ),
    );
  return counted?.total ?? 0;
}
