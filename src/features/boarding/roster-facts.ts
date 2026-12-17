import { and, eq, inArray } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  bookings,
  includingRemoved,
  orders,
  peopleWithRemoved,
  priorVisits,
  trips,
} from "@/db/schema/index";
import { seatNotCancelled } from "@/db/trips/trips";
import { sharedInHorizonReadiness } from "@/features/boarding/blockers";
import { type AboardBlockerKind, aboardBlockerKind } from "@/lib/boarding/readiness";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

/**
 * The facts a roster row carries beside a name (ADR 20260827-people-not-lists). `blocker` comes from the
 * same `inHorizonReadiness` pass as Today and the nav badge, reduced by `aboardBlockerKind`: no second detector.
 */
export type RosterFacts = {
  lastAboardAt: Date | null;
  nextBookingAt: Date | null;
  /** Prior visits on file and no booking here (ADR 20260725-import-prior-visits). */
  importedOnly: boolean;
  /** Null for every record the shop typed in or imported. */
  selfRegisteredAt: Date | null;
  openBalance: boolean;
  blocker: AboardBlockerKind | null;
};

const EMPTY: RosterFacts = {
  lastAboardAt: null,
  nextBookingAt: null,
  importedOnly: false,
  selfRegisteredAt: null,
  openBalance: false,
  blocker: null,
};

/**
 * Four reads bounded by a page of `personIds`, plus the shop-wide readiness pass, the same call the staff
 * shell's badge makes so "who is blocked" has one answer. Instants only; the surface formats in the shop's zone.
 */
export async function rosterFacts(
  db: AppDb,
  shopId: string,
  personIds: readonly string[],
  options: { now?: Date } = {},
): Promise<Map<string, RosterFacts>> {
  const facts = new Map<string, RosterFacts>();
  if (personIds.length === 0) return facts;
  const now = options.now ?? nowDate();
  const ids = [...personIds];

  const [seats, visits, openOrders, evidence, registrations] = await Promise.all([
    db
      .select({ personId: bookings.personId, startsAt: trips.startsAt })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, shopId),
          inArray(bookings.personId, ids),
          seatNotCancelled,
          // A cancelled departure is neither a visit nor a booking ahead.
          eq(trips.status, "scheduled"),
        ),
      ),
    db
      .select({ personId: priorVisits.personId })
      .from(priorVisits)
      .where(and(eq(priorVisits.shopId, shopId), inArray(priorVisits.personId, ids))),
    // A raised invoice still open: narrower than `unpaidBookingCount`, which also counts un-invoiced seats.
    db
      .select({ personId: orders.personId })
      .from(orders)
      .where(
        and(eq(orders.shopId, shopId), inArray(orders.personId, ids), eq(orders.status, "open")),
      ),
    sharedInHorizonReadiness(db, shopId, now),
    // Read here so every roster-facts surface gets it.
    db
      .select({
        id: peopleWithRemoved.id,
        origin: peopleWithRemoved.origin,
        createdAt: peopleWithRemoved.createdAt,
      })
      .from(includingRemoved(peopleWithRemoved))
      .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, ids))),
  ]);

  const importedIds = new Set(visits.map((row) => row.personId));
  const registeredAt = new Map(
    registrations
      .filter((row) => row.origin === "self_registration")
      .map((row) => [row.id, row.createdAt] as const),
  );
  const owingIds = new Set(openOrders.map((row) => row.personId));

  // Pooled across the horizon, then reduced once by `aboardBlockerKind`, which owns the worst-first order.
  const blockedSeats = evidence.trips.flatMap((trip) =>
    (evidence.readinessByTrip.get(trip.id) ?? []).filter(
      (row) => row.readiness.status === "blocked",
    ),
  );

  for (const id of ids) facts.set(id, { ...EMPTY });
  for (const seat of seats) {
    const entry = facts.get(seat.personId);
    if (!entry) continue;
    const ahead = !hasSailed(seat.startsAt, now);
    if (ahead) {
      if (!entry.nextBookingAt || seat.startsAt < entry.nextBookingAt) {
        entry.nextBookingAt = seat.startsAt;
      }
    } else if (!entry.lastAboardAt || seat.startsAt > entry.lastAboardAt) {
      entry.lastAboardAt = seat.startsAt;
    }
  }
  const seated = new Set(seats.map((seat) => seat.personId));
  for (const id of ids) {
    const entry = facts.get(id);
    if (!entry) continue;
    entry.importedOnly = importedIds.has(id) && !seated.has(id);
    // A diver who has been on a boat has a better fact to say.
    entry.selfRegisteredAt = seated.has(id) ? null : (registeredAt.get(id) ?? null);
    entry.openBalance = owingIds.has(id);
    entry.blocker = aboardBlockerKind(
      blockedSeats.filter((row) => row.person.id === id).flatMap((row) => row.readiness.blockers),
    );
  }
  return facts;
}
