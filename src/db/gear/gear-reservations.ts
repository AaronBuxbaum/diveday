/** Gear: reserve, check out, return, release and re-window a unit. Import via `./gear`. */

import { and, asc, count, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { lockSeatRows } from "@/db/bookings/seat-locks";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordDeskLine } from "@/db/platform/operations";
import { violatesExclusionConstraint } from "@/db/platform/query-helpers";
import { bookings, type GearReservation, gearItems, gearReservations } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import {
  type GearItemKind,
  type GearReturnOutcome,
  gearKindIsLifeSupport,
  gearKindIsOnePerDiver,
  gearServiceState,
  type ReservationWindow,
} from "@/lib/gear/gear";
import { trimmedOrNull } from "@/lib/platform/text";
import { type CalendarDate, isValidCalendarDate } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { openServiceConcerns } from "./gear-availability";
import { setGearItemStatus } from "./gear-items";
import { latestServiceClocks } from "./gear-service";
import { liveGearItem, openGearReservation } from "./gear-shared";

export type ReserveGearUnitOutcome =
  | { ok: true; reservation: GearReservation }
  | {
      ok: false;
      reason:
        | "not_found"
        | "booking_not_found"
        | "invalid_window"
        | "unit_out_of_service"
        | "unit_unavailable"
        /** The booking already holds an open unit of a one-per-diver kind. */
        | "already_holds_kind"
        /** The seat is held: nobody's gear until the desk confirms who it is. */
        | "identity_held"
        /** Proposed: the unit has a lapsed service clock or an open concern. */
        | "needs_care"
        /** Hand-picked life support that needs care, not yet "Assign anyway". */
        | "needs_care_confirm";
    };

/** How the pick was made: `proposed`, or a hand-picked life-support unit with `assignAnyway`. */
export type GearPickScreen = { proposed: boolean; assignAnyway?: boolean };

/**
 * Assign one unit to one booking for an inclusive window; `gear_reservations_no_overlap` alone decides double
 * booking (ADR 20260815-minimal-gear-register). `tripId` pins the departure against a stale tab. Under the booking's
 * `for update` lock the pick is refused for a held seat, a second one-per-diver unit (`gearKindIsOnePerDiver`), or a
 * unit needing care on the window's last day (`needs_care`, or `needs_care_confirm` unless `assignAnyway`).
 */
export async function reserveGearUnit(
  db: AppDb,
  input: {
    shopId: string;
    gearItemId: string;
    bookingId: string;
    reservedFrom: string;
    reservedUntil: string;
    tripId?: string;
    screen: GearPickScreen;
  },
): Promise<ReserveGearUnitOutcome> {
  const reservedFrom = input.reservedFrom.trim();
  const reservedUntil = input.reservedUntil.trim();
  if (
    !isValidCalendarDate(reservedFrom) ||
    !isValidCalendarDate(reservedUntil) ||
    reservedUntil < reservedFrom
  ) {
    return { ok: false, reason: "invalid_window" };
  }

  try {
    return await db.transaction(async (tx) => {
      // The unit is read shop-scoped first, so the lock below is only ever
      // taken on a unit this shop owns.
      const [item] = await tx
        .select({ id: gearItems.id, kind: gearItems.kind, status: gearItems.status })
        .from(gearItems)
        .where(
          and(
            eq(gearItems.id, input.gearItemId),
            eq(gearItems.shopId, input.shopId),
            liveGearItem(),
          ),
        )
        .limit(1);
      if (!item) return { ok: false, reason: "not_found" } as const;
      if (item.status !== "in_service")
        return { ok: false, reason: "unit_out_of_service" } as const;

      // Advisory lock per unit: concurrent EXCLUDE checks deadlock (40P01) instead of refusing; serialized, the loser
      // reads 23P01 as `unit_unavailable`. A hash collision only serializes.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('gear_reservations'), hashtext(${item.id}))`,
      );

      // A cancelled booking holds nothing (dive-domain review of the Gear tab's proposals).
      const [booking] = await lockSeatRows(
        tx
          .select({
            id: bookings.id,
            tripId: bookings.tripId,
            personId: bookings.personId,
            identityUnconfirmedAt: bookings.identityUnconfirmedAt,
          })
          .from(bookings)
          .where(
            and(
              eq(bookings.id, input.bookingId),
              eq(bookings.shopId, input.shopId),
              seatNotCancelled,
              input.tripId ? eq(bookings.tripId, input.tripId) : undefined,
            ),
          ),
      );
      if (!booking) return { ok: false, reason: "booking_not_found" } as const;
      if (booking.identityUnconfirmedAt) return { ok: false, reason: "identity_held" } as const;

      const refusal = await screenPickUnderLock(tx, {
        shopId: input.shopId,
        bookingId: booking.id,
        unit: { id: item.id, kind: item.kind },
        careDay: reservedUntil,
        screen: input.screen,
      });
      if (refusal) return { ok: false, reason: refusal } as const;

      const [reservation] = await tx
        .insert(gearReservations)
        .values({
          shopId: input.shopId,
          gearItemId: input.gearItemId,
          bookingId: input.bookingId,
          reservedFrom,
          reservedUntil,
        })
        .returning();
      if (!reservation) return { ok: false, reason: "unit_unavailable" } as const;
      // The manifest catch-up line says the diver's gear changed, never which unit.
      await recordDeskLine(tx, {
        shopId: input.shopId,
        tripId: booking.tripId,
        code: "desk_gear_changed",
        bookingId: booking.id,
        subjectPersonId: booking.personId,
      });
      return { ok: true, reservation } as const;
    });
  } catch (error) {
    if (violatesExclusionConstraint(error, "gear_reservations_no_overlap")) {
      return { ok: false, reason: "unit_unavailable" };
    }
    throw error;
  }
}

/** The pick screen under the booking lock: one-per-diver kinds and care on `careDay`; null keeps the pick. */
async function screenPickUnderLock(
  tx: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    unit: { id: string; kind: GearItemKind };
    careDay: CalendarDate;
    screen: GearPickScreen;
  },
): Promise<"already_holds_kind" | "needs_care" | "needs_care_confirm" | null> {
  if (gearKindIsOnePerDiver(input.unit.kind)) {
    const [held] = await tx
      .select({ id: gearReservations.id })
      .from(gearReservations)
      .innerJoin(
        gearItems,
        and(eq(gearItems.id, gearReservations.gearItemId), eq(gearItems.shopId, input.shopId)),
      )
      .where(
        and(
          eq(gearReservations.shopId, input.shopId),
          eq(gearReservations.bookingId, input.bookingId),
          openGearReservation(),
          eq(gearItems.kind, input.unit.kind),
          liveGearItem(),
        ),
      )
      .limit(1);
    if (held) return "already_holds_kind";
  }
  const asks = input.screen.proposed
    ? "needs_care"
    : gearKindIsLifeSupport(input.unit.kind) && !input.screen.assignAnyway
      ? "needs_care_confirm"
      : null;
  if (!asks) return null;

  // One after the other: a transaction is one connection.
  const clocks = await latestServiceClocks(tx, input.shopId, [input.unit.id]);
  const concerns = await openServiceConcerns(tx, input.shopId, [input.unit]);
  const lapsed =
    gearServiceState(clocks.get(input.unit.id) ?? [], input.careDay).state === "overdue";
  return lapsed || concerns.has(input.unit.id) ? asks : null;
}

export type GearReservationActionOutcome =
  | { ok: true }
  | {
      ok: false;
      reason: "not_found" | "already_returned" | "already_checked_out" | "concern_needs_words";
    };

/** Record the handover once: `checked_out_at` is when it left, and a double tap must not rewrite it. */
export async function checkOutGearReservation(
  db: AppDb,
  input: { shopId: string; reservationId: string },
): Promise<GearReservationActionOutcome> {
  const [updated] = await db
    .update(gearReservations)
    .set({ checkedOutAt: nowDate() })
    .where(
      and(
        eq(gearReservations.id, input.reservationId),
        eq(gearReservations.shopId, input.shopId),
        openGearReservation(),
        isNull(gearReservations.checkedOutAt),
      ),
    )
    .returning({ id: gearReservations.id });
  if (updated) return { ok: true };
  const existing = await reservationStamps(db, input);
  if (!existing) return { ok: false, reason: "not_found" };
  return { ok: false, reason: existing.returnedAt ? "already_returned" : "already_checked_out" };
}

/** Close the reservation and free the window. No outcome means "nobody said"; a service concern must carry a note. */
export async function returnGearReservation(
  db: AppDb,
  input: {
    shopId: string;
    reservationId: string;
    note?: string;
    outcome?: GearReturnOutcome;
  },
): Promise<GearReservationActionOutcome> {
  const note = trimmedOrNull(input.note);
  if (input.outcome === "service_concern" && !note) {
    return { ok: false, reason: "concern_needs_words" };
  }
  const [updated] = await db
    .update(gearReservations)
    .set({ returnedAt: nowDate(), returnNote: note, returnOutcome: input.outcome ?? null })
    .where(
      and(
        eq(gearReservations.id, input.reservationId),
        eq(gearReservations.shopId, input.shopId),
        openGearReservation(),
      ),
    )
    .returning({ id: gearReservations.id });
  if (updated) return { ok: true };
  return {
    ok: false,
    reason: (await reservationStamps(db, input)) ? "already_returned" : "not_found",
  };
}

/** Hand one diver's set over in one act; already-out units stay as they were, nothing left is `not_found`. */
export async function checkOutTripGearSet(
  db: AppDb,
  input: { shopId: string; bookingId: string },
): Promise<GearReservationActionOutcome> {
  const handedOver = await db
    .update(gearReservations)
    .set({ checkedOutAt: nowDate() })
    .where(
      and(
        eq(gearReservations.shopId, input.shopId),
        eq(gearReservations.bookingId, input.bookingId),
        isNull(gearReservations.checkedOutAt),
        openGearReservation(),
      ),
    )
    .returning({ id: gearReservations.id });
  return handedOver.length > 0 ? { ok: true } : { ok: false, reason: "not_found" };
}

/**
 * Bring a set home in one act with one outcome; only checked-out units close, none is `not_found`, a note-less
 * concern refuses before any write. With a concern, `pullGearItemIds` sends ticked units this return closed to
 * `needs_service` ({@link setGearItemStatus}); never automatic, no `gear_service_events` row.
 */
export async function returnTripGearSet(
  db: AppDb,
  input: {
    shopId: string;
    bookingId: string;
    outcome: GearReturnOutcome;
    note?: string;
    pullGearItemIds?: readonly string[];
  },
): Promise<GearSetReturnOutcome> {
  const note = trimmedOrNull(input.note);
  if (input.outcome === "service_concern" && !note) {
    return { ok: false, reason: "concern_needs_words" };
  }
  return db.transaction(async (tx) => {
    const returned = await tx
      .update(gearReservations)
      .set({ returnedAt: nowDate(), returnNote: note, returnOutcome: input.outcome })
      .where(
        and(
          eq(gearReservations.shopId, input.shopId),
          eq(gearReservations.bookingId, input.bookingId),
          isNotNull(gearReservations.checkedOutAt),
          openGearReservation(),
        ),
      )
      .returning({ id: gearReservations.id, gearItemId: gearReservations.gearItemId });
    if (returned.length === 0) return { ok: false, reason: "not_found" } as const;
    const pulled = await pullReturnedUnitsForService(tx, {
      shopId: input.shopId,
      outcome: input.outcome,
      note,
      returnedGearItemIds: returned.map((row) => row.gearItemId),
      pullGearItemIds: input.pullGearItemIds,
    });
    return { ok: true, pulled } as const;
  });
}

/** How many units the return pulled to the bench, so "Pulled for service" is said only when one moved. */
export type GearSetReturnOutcome =
  | { ok: true; pulled: number }
  | Extract<GearReservationActionOutcome, { ok: false }>;

/** The pull step both set returns share: concern only, closed units only, `in_service` only; no service event. */
export async function pullReturnedUnitsForService(
  tx: DbExecutor,
  input: {
    shopId: string;
    outcome: GearReturnOutcome;
    note: string | null;
    returnedGearItemIds: readonly string[];
    pullGearItemIds?: readonly string[];
  },
): Promise<number> {
  if (input.outcome !== "service_concern") return 0;
  const ticked = new Set(input.pullGearItemIds ?? []);
  const toPull = input.returnedGearItemIds.filter((id) => ticked.has(id));
  if (toPull.length === 0) return 0;
  const onTheWall = await tx
    .select({ id: gearItems.id })
    .from(gearItems)
    .where(
      and(
        eq(gearItems.shopId, input.shopId),
        inArray(gearItems.id, toPull),
        eq(gearItems.status, "in_service"),
        liveGearItem(),
      ),
    );
  let pulled = 0;
  for (const unit of onTheWall) {
    const moved = await setGearItemStatus(tx, {
      shopId: input.shopId,
      gearItemId: unit.id,
      status: "needs_service",
      serviceNote: input.note ?? undefined,
    });
    if (moved.ok) pulled += 1;
  }
  return pulled;
}

/** Un-assign a unit that never left: a stamp (`released_at`, who), never a delete; an out unit must be returned. */
export async function releaseGearReservation(
  db: AppDb,
  input: { shopId: string; reservationId: string; releasedByPersonId: string },
): Promise<GearReservationActionOutcome> {
  const [released] = await db
    .update(gearReservations)
    .set({ releasedAt: nowDate(), releasedByPersonId: input.releasedByPersonId })
    .where(
      and(
        eq(gearReservations.id, input.reservationId),
        eq(gearReservations.shopId, input.shopId),
        isNull(gearReservations.checkedOutAt),
        openGearReservation(),
      ),
    )
    .returning({ id: gearReservations.id, bookingId: gearReservations.bookingId });
  if (released) {
    // The same handoff line; a bookingless counter rental has no departure.
    const [booking] = released.bookingId
      ? await db
          .select({ id: bookings.id, tripId: bookings.tripId, personId: bookings.personId })
          .from(bookings)
          .where(and(eq(bookings.id, released.bookingId), eq(bookings.shopId, input.shopId)))
          .limit(1)
      : [];
    if (booking) {
      await recordDeskLine(db, {
        shopId: input.shopId,
        tripId: booking.tripId,
        code: "desk_gear_changed",
        bookingId: booking.id,
        subjectPersonId: booking.personId,
      });
    }
    return { ok: true };
  }
  const stamps = await reservationStamps(db, input);
  if (!stamps) return { ok: false, reason: "not_found" };
  // A returned row may lack a check-out stamp, so name the state that blocks.
  return { ok: false, reason: stamps.returnedAt ? "already_returned" : "already_checked_out" };
}

/** On cancellation, release uncollected units; checked-out ones stay. `released_by_person_id` null: the system let go. */
export async function releaseUnclaimedGearReservations(
  db: DbExecutor,
  input: {
    shopId: string;
    bookingId: string;
    /** Only these kinds: a seat that stops diving keeps its mask (ADR 20261007-participant-types). Omitted: all. */
    kinds?: readonly GearItemKind[];
  },
): Promise<void> {
  if (input.kinds?.length === 0) return;
  await db
    .update(gearReservations)
    .set({ releasedAt: nowDate() })
    .where(
      and(
        eq(gearReservations.shopId, input.shopId),
        eq(gearReservations.bookingId, input.bookingId),
        isNull(gearReservations.checkedOutAt),
        openGearReservation(),
        input.kinds
          ? inArray(
              gearReservations.gearItemId,
              db
                .select({ id: gearItems.id })
                .from(gearItems)
                .where(
                  and(
                    eq(gearItems.shopId, input.shopId),
                    inArray(gearItems.kind, [...input.kinds]),
                  ),
                ),
            )
          : undefined,
      ),
    );
}

/** The trip-level twin, for departure cancels that keep their bookings; checked-out units stay. */
export async function releaseUnclaimedGearReservationsForTrips(
  db: DbExecutor,
  input: { shopId: string; tripIds: readonly string[] },
): Promise<void> {
  if (input.tripIds.length === 0) return;
  await db
    .update(gearReservations)
    .set({ releasedAt: nowDate() })
    .where(
      and(
        eq(gearReservations.shopId, input.shopId),
        isNull(gearReservations.checkedOutAt),
        openGearReservation(),
        inArray(
          gearReservations.bookingId,
          db
            .select({ id: bookings.id })
            .from(bookings)
            .where(
              and(eq(bookings.shopId, input.shopId), inArray(bookings.tripId, [...input.tripIds])),
            ),
        ),
      ),
    );
}

/**
 * Slide a moved departure's uncollected reservations onto its new dates; checked-out units stay. A collision with
 * `gear_reservations_no_overlap` releases the loser and is counted back to the board. Each update in its own
 * savepoint, since a failed statement aborts the caller's (`moveTrip`'s) transaction on Postgres.
 */
export async function rewindowTripGearReservations(
  tx: DbExecutor,
  input: { shopId: string; tripId: string; window: ReservationWindow },
): Promise<{ moved: number; released: number }> {
  const open = await tx
    .select({ id: gearReservations.id })
    .from(gearReservations)
    .innerJoin(bookings, eq(bookings.id, gearReservations.bookingId))
    .where(
      and(
        eq(gearReservations.shopId, input.shopId),
        eq(bookings.tripId, input.tripId),
        isNull(gearReservations.checkedOutAt),
        openGearReservation(),
      ),
    )
    .orderBy(asc(gearReservations.id));

  let moved = 0;
  let released = 0;
  // Sequential, never a fan-out: this runs inside `moveTrip`'s transaction,
  // which is one checked-out client (`scripts/check-db-concurrency.mjs`).
  for (const reservation of open) {
    try {
      await tx.transaction(async (sp) => {
        await sp
          .update(gearReservations)
          .set({ reservedFrom: input.window.from, reservedUntil: input.window.until })
          .where(eq(gearReservations.id, reservation.id));
      });
      moved += 1;
    } catch (error) {
      if (!violatesExclusionConstraint(error, "gear_reservations_no_overlap")) throw error;
      await tx
        .update(gearReservations)
        .set({ releasedAt: nowDate() })
        .where(eq(gearReservations.id, reservation.id));
      released += 1;
    }
  }
  return { moved, released };
}

/** Open reservations on a departure, by the same predicate as above; a count, never an availability check. */
export async function countOpenTripGearReservations(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<number> {
  const [counted] = await db
    .select({ total: count() })
    .from(gearReservations)
    .innerJoin(bookings, eq(bookings.id, gearReservations.bookingId))
    .where(
      and(
        eq(gearReservations.shopId, shopId),
        eq(bookings.tripId, tripId),
        isNull(gearReservations.checkedOutAt),
        openGearReservation(),
      ),
    );
  return counted?.total ?? 0;
}

async function reservationStamps(
  db: AppDb,
  input: { shopId: string; reservationId: string },
): Promise<{ checkedOutAt: Date | null; returnedAt: Date | null } | null> {
  const [row] = await db
    .select({
      checkedOutAt: gearReservations.checkedOutAt,
      returnedAt: gearReservations.returnedAt,
    })
    .from(gearReservations)
    .where(
      and(
        eq(gearReservations.id, input.reservationId),
        eq(gearReservations.shopId, input.shopId),
        // A released hold is gone to every action, as it was when the release deleted it.
        isNull(gearReservations.releasedAt),
      ),
    )
    .limit(1);
  return row ?? null;
}
