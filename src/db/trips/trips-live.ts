import { and, eq, isNull, or, type SQL, sql } from "drizzle-orm";
import type { TripRows } from "@/db/schema";

/**
 * **"This departure is a real one, not a rehearsal"** (ADR
 * 20261012-rehearsal-departures).
 *
 * Every read that faces outward — a public page or feed, a report, the
 * export, the availability answer, a message about to be sent, an integration
 * — carries this. Staff operations reads do not: a
 * rehearsal is meant to be seated, checked in and rolled-called like the real
 * thing. `src/db/money/rehearsal-coverage.test.ts` walks the outward folders and
 * fails any read of a table tied to a departure that carries neither this nor
 * `includingRehearsals()`.
 */
export const notRehearsal = (trip: TripRows) => eq(trip.isRehearsal, false);

export const noDepartureOrNotRehearsal = (leftJoined: TripRows) =>
  or(isNull(leftJoined.id), notRehearsal(leftJoined));

const REHEARSALS_LEFT_OUT = Symbol("rehearsals left out");

export type RealDepartures = SQL & { readonly [REHEARSALS_LEFT_OUT]: true };

export const realDepartures = (
  trip: TripRows,
  ...conditions: (SQL | undefined)[]
): RealDepartures =>
  Object.assign(sql`(${and(notRehearsal(trip), ...conditions)})`, {
    [REHEARSALS_LEFT_OUT]: true as const,
  });

/**
 * The shop-owned, live, non-private trip scope shared by public reef reads.
 * Callers keep their own evidence-row filters, rehearsal and date/site filters;
 * this helper does not say whether a trip has sailed or is a rehearsal.
 */
export const livePublicTripForShop = (trip: TripRows, shopId: string) =>
  and(eq(trip.shopId, shopId), isNull(trip.deletedAt), eq(trip.isPrivate, false));
