/**
 * Gear: which units are free to hand out, open service concerns, and what a
 * trip has assigned. Imported through the `./gear` barrel.
 */

import {
  and,
  asc,
  desc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  lt,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { unshownOrder } from "@/db/platform/query-helpers";
import { asBoolean } from "@/db/platform/sql-values";
import { bookings, gearItems, gearReservations, gearServiceEvents, shops } from "@/db/schema";
import {
  type GearItemKind,
  type GearItemStatus,
  type GearServiceState,
  gearServiceState,
  type O2CleanStanding,
  o2CleanStanding,
  serviceConcernStillOpen,
} from "@/lib/gear/gear";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { latestServiceClocks } from "./gear-service";
import { liveGearItem, openGearReservation } from "./gear-shared";

export type AvailableGearUnit = {
  id: string;
  kind: GearItemKind;
  label: string;
  size: string | null;
  /** A regulator kept for enriched air; null for every other kind. */
  nitroxDesignated: boolean | null;
  /** A wetsuit's thickness in millimetres; null when not said and on every other kind. */
  thicknessMm: number | null;
  /**
   * The unit's most urgent clock, so the picker can say "service overdue"
   * in the option itself. Informing at the moment of the decision, never
   * hiding the unit — the dock decides.
   */
  serviceState: GearServiceState;
  /**
   * It last came home flagged as a service concern, and nobody has written
   * the care that answers it since (`serviceConcernStillOpen`). Said in the
   * picker the way a lapsed clock is; never proposed.
   */
  serviceConcern: boolean;
  /**
   * Where a tank's oxygen cleaning stands today, the day the counter fills it
   * (`o2CleanStanding`; the rental's tank line reads the same day), so the counter can warn on an EANx fill without a
   * current one; null for every other kind. Informs, never gates.
   */
  o2Clean: O2CleanStanding | null;
  /** Only the counter's opt-in read includes reasons for units it cannot lend. */
  unavailable?: "unit_out_of_service" | "unit_unavailable" | null;
};

/**
 * The units among these whose last return still stands as a service concern
 * (`serviceConcernStillOpen`). Two reads, and the second only when the first
 * finds a concern at all: the newest closed reservation per unit that came
 * home with an outcome, then the service history of the flagged ones.
 *
 * A return with no outcome is skipped, not read as "all good": the register's
 * quick Return and the unit page's Return close a reservation without anybody
 * saying how the unit came home, and letting that row stand as the last word
 * would wipe the concern the return before it raised (dive-domain review).
 */
export async function openServiceConcerns(
  db: DbExecutor,
  shopId: string,
  units: readonly { id: string; kind: GearItemKind }[],
): Promise<Set<string>> {
  if (units.length === 0) return new Set();
  const lastReturns = await db
    .selectDistinctOn([gearReservations.gearItemId], {
      gearItemId: gearReservations.gearItemId,
      outcome: gearReservations.returnOutcome,
      returnedAt: gearReservations.returnedAt,
    })
    .from(gearReservations)
    .where(
      and(
        eq(gearReservations.shopId, shopId),
        inArray(
          gearReservations.gearItemId,
          units.map((unit) => unit.id),
        ),
        isNotNull(gearReservations.returnedAt),
        isNotNull(gearReservations.returnOutcome),
      ),
    )
    .orderBy(
      ...unshownOrder(
        gearReservations.gearItemId,
        desc(gearReservations.returnedAt),
        desc(gearReservations.id),
      ),
    );
  const flagged = lastReturns.filter(
    (row): row is typeof row & { returnedAt: Date } =>
      row.outcome === "service_concern" && row.returnedAt !== null,
  );
  if (flagged.length === 0) return new Set();

  const [shop] = await db
    .select({ timezone: shops.timezone })
    .from(shops)
    .where(eq(shops.id, shopId))
    .limit(1);
  const events = await db
    .select({
      gearItemId: gearServiceEvents.gearItemId,
      kind: gearServiceEvents.kind,
      servicedOn: gearServiceEvents.servicedOn,
      createdAt: gearServiceEvents.createdAt,
    })
    .from(gearServiceEvents)
    .where(
      and(
        eq(gearServiceEvents.shopId, shopId),
        inArray(
          gearServiceEvents.gearItemId,
          flagged.map((row) => row.gearItemId),
        ),
      ),
    );
  const kindById = new Map(units.map((unit) => [unit.id, unit.kind]));
  const open = new Set<string>();
  for (const row of flagged) {
    const kind = kindById.get(row.gearItemId);
    if (!kind) continue;
    const stillOpen = serviceConcernStillOpen(
      kind,
      {
        outcome: row.outcome,
        returnedOn: calendarDateInTimezone(row.returnedAt, shop?.timezone ?? "UTC"),
        returnedAt: row.returnedAt,
      },
      events.filter((event) => event.gearItemId === row.gearItemId),
    );
    if (stillOpen) open.add(row.gearItemId);
  }
  return open;
}

/**
 * Units a staffer could assign for a window: in service, with no open
 * reservation overlapping it, and not physically out the door — a unit
 * checked out and past its window doesn't overlap next weekend, but it is
 * not on the wall either, and offering it packs a boat around an empty peg.
 * One kind, or the whole fleet for a picker that groups. Advisory only —
 * the exclusion constraint is the arbiter, this just keeps the picker honest.
 * The counter may opt into unavailable rows too, carrying an explicit reason
 * so a refused selection stays visible for removal; that never lends a unit.
 */
export async function listAvailableGearUnits(
  db: AppDb,
  shopId: string,
  options: {
    from: CalendarDate;
    until: CalendarDate;
    todayLocal: CalendarDate;
    kind?: GearItemKind;
    /** Counter cart only: keep unavailable units visible, never eligible to lend. */
    includeUnavailable?: boolean;
    /**
     * The day the service clocks are read on; today unless said. The counter
     * reads them on the window's last day (`counterRentalServiceVerdicts`).
     */
    serviceAsOf?: CalendarDate;
  },
): Promise<AvailableGearUnit[]> {
  const reservedForWindow = db
    .select({ one: sql`1` })
    .from(gearReservations)
    .where(
      and(
        eq(gearReservations.shopId, shopId),
        eq(gearReservations.gearItemId, gearItems.id),
        openGearReservation(),
        or(
          and(
            lte(gearReservations.reservedFrom, options.until),
            gte(gearReservations.reservedUntil, options.from),
          ),
          // An out unit stays unavailable after its promised return day.
          // A lapsed reservation never collected is still on the wall.
          and(
            isNotNull(gearReservations.checkedOutAt),
            lt(gearReservations.reservedUntil, options.todayLocal),
          ),
        ),
      ),
    );
  const units = await db
    .select({
      id: gearItems.id,
      kind: gearItems.kind,
      label: gearItems.label,
      size: gearItems.size,
      nitroxDesignated: gearItems.nitroxDesignated,
      thicknessMm: gearItems.thicknessMm,
      status: gearItems.status,
      reserved: options.includeUnavailable
        ? exists(reservedForWindow)
        : sql`false`.mapWith(asBoolean),
    })
    .from(gearItems)
    .where(
      and(
        eq(gearItems.shopId, shopId),
        liveGearItem(),
        options.kind ? eq(gearItems.kind, options.kind) : undefined,
        options.includeUnavailable ? undefined : eq(gearItems.status, "in_service"),
        options.includeUnavailable ? undefined : notExists(reservedForWindow),
      ),
    )
    .orderBy(asc(gearItems.label));

  const [clocksByItem, concerns] = await Promise.all([
    latestServiceClocks(
      db,
      shopId,
      units.map((unit) => unit.id),
    ),
    openServiceConcerns(db, shopId, units),
  ]);
  return units.map(({ status, reserved, ...unit }) => {
    const unavailable: AvailableGearUnit["unavailable"] =
      status !== "in_service" ? "unit_out_of_service" : reserved ? "unit_unavailable" : null;
    return {
      ...unit,
      ...(options.includeUnavailable ? { unavailable } : {}),
      serviceState: gearServiceState(
        clocksByItem.get(unit.id) ?? [],
        options.serviceAsOf ?? options.todayLocal,
      ),
      serviceConcern: concerns.has(unit.id),
      o2Clean:
        unit.kind === "tank"
          ? // The day of the fill, today, as the rental's own record reads it
            //, not the window's last day the service screen uses.
            o2CleanStanding(clocksByItem.get(unit.id) ?? [], options.todayLocal)
          : null,
    };
  });
}

/** The kind of each of these units this shop owns and has not deleted. */
export async function gearItemKindsById(
  db: AppDb,
  shopId: string,
  ids: readonly string[],
): Promise<Map<string, GearItemKind>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({ id: gearItems.id, kind: gearItems.kind })
    .from(gearItems)
    .where(and(eq(gearItems.shopId, shopId), inArray(gearItems.id, [...ids]), liveGearItem()));
  return new Map(rows.map((row) => [row.id, row.kind]));
}

export type TripGearAssignment = {
  reservationId: string;
  /** The unit itself, so a caller can ask its service clocks about it. */
  gearItemId: string;
  bookingId: string;
  kind: GearItemKind;
  label: string;
  size: string | null;
  reservedFrom: CalendarDate;
  reservedUntil: CalendarDate;
  checkedOutAt: Date | null;
  /**
   * The unit's own status now, not when it was assigned: a technician can
   * pull an assigned unit off the wall ("Needs service") days before the
   * departure, and the Gear tab must say so on the row that holds it.
   */
  status: GearItemStatus;
  /** What the technician wrote when they pulled it, if anything. */
  serviceNote: string | null;
  /** A wetsuit's whole-mm thickness, to compare with the day's (domain review F3). */
  thicknessMm: number | null;
};

/** Open assignments for one departure's roster, keyed by booking. */
export async function listTripGearAssignments(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<Map<string, TripGearAssignment[]>> {
  return listGearAssignmentsOnTrips(db, shopId, [tripId]);
}

export async function listGearAssignmentsOnTrips(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Map<string, TripGearAssignment[]>> {
  const rows = await db
    .select({
      reservationId: gearReservations.id,
      gearItemId: gearItems.id,
      // This is the departure roster's booking-only view.
      bookingId: bookings.id,
      kind: gearItems.kind,
      label: gearItems.label,
      size: gearItems.size,
      reservedFrom: gearReservations.reservedFrom,
      reservedUntil: gearReservations.reservedUntil,
      checkedOutAt: gearReservations.checkedOutAt,
      status: gearItems.status,
      serviceNote: gearItems.serviceNote,
      thicknessMm: gearItems.thicknessMm,
    })
    .from(gearReservations)
    .innerJoin(bookings, eq(bookings.id, gearReservations.bookingId))
    .innerJoin(gearItems, eq(gearItems.id, gearReservations.gearItemId))
    .where(
      and(
        eq(gearReservations.shopId, shopId),
        inArray(bookings.tripId, [...tripIds]),
        openGearReservation(),
        liveGearItem(),
      ),
    )
    .orderBy(asc(gearItems.kind), asc(gearItems.label));

  const byBooking = new Map<string, TripGearAssignment[]>();
  for (const row of rows) {
    const bucket = byBooking.get(row.bookingId) ?? [];
    bucket.push(row);
    byBooking.set(row.bookingId, bucket);
  }
  return byBooking;
}
