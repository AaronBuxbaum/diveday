import { and, eq, inArray, isNull, lte, ne, or } from "drizzle-orm";
import { releasePackageCoverageForBooking } from "@/db/bookings/bookings";
import type { AppDb, DbExecutor } from "@/db/client";
import { releaseUnclaimedGearReservationsForTrips } from "@/db/gear/gear-reservations";
import {
  bookings,
  crewMarks,
  executedDives,
  incidentReports,
  includingDeleted,
  seatMarks,
  shops,
  trips,
  tripsWithDeleted,
} from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { REHEARSAL_KEPT_DAYS, rehearsalMayClear } from "@/lib/demo/rehearsal-clearing";
import type { RehearsalIds } from "@/lib/demo/rehearsal-export";
import { log } from "@/lib/platform/log";
import { isUuid } from "@/lib/platform/uuid";
import { DAY_MS, nowDate } from "@/lib/time/clock";

/**
 * **Rehearsal departures** (ADR 20261012-rehearsal-departures; glossary
 * "Rehearsal").
 *
 * A rehearsal is a departure a shop runs for training day: staff seat test
 * divers, check them in, call the roll, close it out. Nothing about it leaves
 * the shop. The flag is `trips.is_rehearsal`; this module holds the pieces of
 * honouring it that are more than a `notRehearsal()` in a query:
 *
 * - `notificationHeldForRehearsal` (`rehearsal-holds.ts`), the check every outbound email path
 *   in `src/db/messages/notifications/` asks before a provider is called;
 * - {@link isRehearsalTrip}, the check the push and crew paths ask;
 * - {@link clearFinishedRehearsals}, the nightly delete;
 * - {@link shopRehearsalIds}, what the export leaves out.
 *
 * The full list of places that honour the flag is the ADR's, and
 * `src/db/money/rehearsal-coverage.test.ts` walks it.
 */

/** Whether this departure, in this shop, is a rehearsal. Deleted rows included. */
export async function isRehearsalTrip(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<boolean> {
  if (!isUuid(tripId)) return false;
  const [row] = await db
    .select({ isRehearsal: tripsWithDeleted.isRehearsal })
    .from(includingDeleted(tripsWithDeleted))
    .where(and(eq(tripsWithDeleted.id, tripId), eq(tripsWithDeleted.shopId, shopId)))
    .limit(1);
  return row?.isRehearsal === true;
}

/**
 * **The nightly delete** (ADR 20261012-rehearsal-departures): a rehearsal is
 * taken off the board, and its seats cancelled, once `rehearsalMayClear`
 * says so — a full night in the shop's zone since it was due home, and the
 * fly-safe look-back run out, so no later boat still counts its divers' day.
 *
 * **A rehearsal with real evidence is never cleared here** (see
 * {@link rehearsalsWithEvidence}): a diver or crew boarding, an after-dive
 * count, a logged dive or an incident report is a record of people in the
 * water, and only an owner deletes that.
 * The trip page says so on its banner.
 *
 * Soft, like every delete (ADR 20260820-every-delete-is-soft): the departure
 * keeps its rows and gains `deleted_at`. The seats are cancelled by a direct
 * status write rather than through the cancellation path, because that path
 * tells the diver and a rehearsal tells nobody anything; what the path would
 * give back — prepaid dives and unclaimed gear — is given back here. Returns
 * how many departures it cleared.
 *
 * Across every shop: it runs from the nightly trip-series cron
 * (`src/app/api/cron/trip-series/`), which has no shop and logs the count.
 */
// no-shop-ok: a scheduled job or dev tool that walks every shop; no person calls it
export async function clearFinishedRehearsals(db: AppDb, now: Date = nowDate()): Promise<number> {
  const horizon = new Date(now.getTime() - REHEARSAL_KEPT_DAYS * DAY_MS);
  const candidates = await db
    .select({ id: trips.id, shopId: trips.shopId, endsAt: trips.endsAt, zone: shops.timezone })
    .from(trips)
    .innerJoin(shops, eq(shops.id, trips.shopId))
    .where(and(eq(trips.isRehearsal, true), lte(trips.endsAt, horizon)));
  const due = candidates.filter((trip) => rehearsalMayClear(trip.endsAt, now, trip.zone));
  let cleared = 0;
  let keptCount = 0;
  // One shop at a time: the evidence is read inside the shop that owns it, on
  // the event tables' `shop_id`-led indexes.
  for (const shopId of new Set(due.map((trip) => trip.shopId))) {
    const shopDue = due.filter((trip) => trip.shopId === shopId).map((trip) => trip.id);
    const kept = await rehearsalsWithEvidence(db, shopId, shopDue);
    keptCount += kept.size;
    const tripIds = shopDue.filter((id) => !kept.has(id));
    if (tripIds.length === 0) continue;
    await db.transaction((tx) => clearShopRehearsals(tx, shopId, tripIds, now));
    cleared += tripIds.length;
  }
  if (keptCount > 0) log("rehearsal.kept_with_evidence", "info", { count: keptCount });
  return cleared;
}

async function clearShopRehearsals(
  tx: DbExecutor,
  shopId: string,
  tripIds: string[],
  now: Date,
): Promise<void> {
  await tx
    .update(tripsWithDeleted)
    .set({ deletedAt: now })
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        inArray(tripsWithDeleted.id, tripIds),
        isNull(tripsWithDeleted.deletedAt),
      ),
    );
  // Unclaimed units first, while the seats still read as the trip's.
  await releaseUnclaimedGearReservationsForTrips(tx, { shopId, tripIds });
  const seats = await tx
    .update(bookings)
    .set({ status: "cancelled" })
    .where(and(eq(bookings.shopId, shopId), inArray(bookings.tripId, tripIds), seatNotCancelled))
    .returning({ id: bookings.id });
  // A rehearsal seat spends no prepaid dive (`settlePackageCoverage`); this
  // gives back any one spent before that rule, or by a path that missed it.
  for (const seat of seats) await releasePackageCoverageForBooking(tx, shopId, seat.id);
}

/**
 * The rehearsals among this shop's `tripIds` that carry real evidence: a
 * diver or crew boarding at the dock, any after-dive count of either, a
 * logged dive, or an incident report, draft or filed. Only rows stamped with
 * this shop count, and every read leads with `shop_id` like its index.
 *
 * Two policies, stated side by side so neither is "fixed" to match the other:
 * - **This sweep** treats a dockside `not_boarded` as clerical. A drill where
 *   nobody left the dock has nothing an investigator would ask for, so the
 *   nightly delete may clear it.
 * - **The staff delete door** (`countRollCallEvidence` in `trips-schedule.ts`)
 *   refuses on *any* roll-call row, dockside ones included: a person pressing
 *   Delete on a departure someone has started calling is told no, and the
 *   automatic sweep is the only thing that clears a clerical-only rehearsal.
 */
export async function rehearsalsWithEvidence(
  db: DbExecutor,
  shopId: string,
  tripIds: readonly string[],
): Promise<Set<string>> {
  if (tripIds.length === 0) return new Set();
  const counted = await db
    .selectDistinct({ tripId: seatMarks.tripId })
    .from(seatMarks)
    .where(
      and(
        eq(seatMarks.shopId, shopId),
        inArray(seatMarks.tripId, [...tripIds]),
        or(eq(seatMarks.status, "boarded"), ne(seatMarks.checkpoint, "departure")),
      ),
    );
  const crew = await db
    .selectDistinct({ tripId: crewMarks.tripId })
    .from(crewMarks)
    .where(
      and(
        eq(crewMarks.shopId, shopId),
        inArray(crewMarks.tripId, [...tripIds]),
        or(eq(crewMarks.status, "boarded"), ne(crewMarks.checkpoint, "departure")),
      ),
    );
  const reported = await db
    .selectDistinct({ tripId: incidentReports.tripId })
    .from(incidentReports)
    .where(
      and(
        eq(incidentReports.shopId, shopId),
        inArray(incidentReports.tripId, [...tripIds]),
        // A discarded draft is not evidence of anything.
        isNull(incidentReports.deletedAt),
      ),
    );
  const logged = await db
    .selectDistinct({ tripId: executedDives.tripId })
    .from(executedDives)
    .where(
      and(
        eq(executedDives.shopId, shopId),
        inArray(executedDives.tripId, [...tripIds]),
        isNull(executedDives.deletedAt),
      ),
    );
  return new Set([...counted, ...crew, ...reported, ...logged].map((row) => row.tripId));
}

/**
 * Every rehearsal this shop has held, and every seat on one, cleared or not:
 * what the export leaves out (`withoutRehearsals`, `src/lib/demo/rehearsal-export.ts`).
 */
export async function shopRehearsalIds(db: DbExecutor, shopId: string): Promise<RehearsalIds> {
  const rows = await db
    .select({ tripId: tripsWithDeleted.id, bookingId: bookings.id })
    .from(includingDeleted(tripsWithDeleted))
    .leftJoin(bookings, and(eq(bookings.tripId, tripsWithDeleted.id), eq(bookings.shopId, shopId)))
    .where(and(eq(tripsWithDeleted.shopId, shopId), eq(tripsWithDeleted.isRehearsal, true)));
  return {
    tripIds: new Set(rows.map((row) => row.tripId)),
    bookingIds: new Set(rows.flatMap((row) => (row.bookingId ? [row.bookingId] : []))),
  };
}
