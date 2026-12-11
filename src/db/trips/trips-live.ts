import { and, eq, isNull } from "drizzle-orm";
import type { TripRows } from "@/db/schema";

/**
 * **"This departure is a real one, not a rehearsal"** (ADR
 * 20261012-rehearsal-departures).
 *
 * Every read that faces outward — a public page or feed, a report, the
 * export, the availability answer, a message about to be sent, an integration
 * — carries this. Staff operations reads do not: a
 * rehearsal is meant to be seated, checked in and rolled-called like the real
 * thing. `src/db/money/rehearsal-coverage.test.ts` walks the outward modules and
 * fails any read of `trips` in them that carries neither this nor a
 * `diveday:allow-rehearsal: <why>` comment.
 */
export const notRehearsal = (trip: TripRows) => eq(trip.isRehearsal, false);

/**
 * The shop-owned, live, non-private trip scope shared by public reef reads.
 * Callers keep their own evidence-row filters, rehearsal and date/site filters;
 * this helper does not say whether a trip has sailed or is a rehearsal.
 */
export const livePublicTripForShop = (trip: TripRows, shopId: string) =>
  and(eq(trip.shopId, shopId), isNull(trip.deletedAt), eq(trip.isPrivate, false));
