import { and, asc, eq, gte, isNotNull, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { pushManifestChanged } from "@/db/messages/push-subscriptions";
import { unshownOrder } from "@/db/platform/query-helpers";
import { bookings, manifestRevisions, trips } from "@/db/schema";
import { seatNotCancelled } from "@/db/trips/trips-queries";
import { liveEnvironment } from "@/lib/platform/env";
import { errorCodeToken } from "@/lib/platform/error-token";
import { liveChannel } from "@/lib/platform/live-channel";
import { log } from "@/lib/platform/log";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

/**
 * How many changes this departure's manifest has had: what an open screen asks for every few seconds (ADR
 * 20270102-manifest-revision-polling). Zero before the first change, and for a departure that is not this shop's.
 */
export async function manifestRevision(db: AppDb, shopId: string, tripId: string): Promise<number> {
  const [row] = await db
    .select({ revision: manifestRevisions.revision })
    .from(manifestRevisions)
    .where(and(eq(manifestRevisions.shopId, shopId), eq(manifestRevisions.tripId, tripId)));
  return row ? row.revision : 0;
}

/**
 * Raise "these departures' roll call changed". Every counter is written before the first message goes out, so a
 * slow live channel delays no screen's own check. Awaited, since a serverless runtime can freeze an unawaited promise; never
 * throws, because the roll-call write already committed and an open screen still re-reads on its slower timer.
 */
export async function publishManifestEvent(
  db: AppDb,
  shopId: string,
  ...tripIds: string[]
): Promise<void> {
  const changed = new Set(tripIds);
  // A charter seat marked as a training dive is asked the forms
  // of a seat on this departure, and boards on whether that seat still holds:
  // whatever changed here can change what the charter's manifest says.
  for (const tripId of tripIds) {
    for (const charterId of await chartersMarkedOn(db, shopId, tripId)) changed.add(charterId);
  }
  const counted: Counted[] = [];
  for (const tripId of changed) counted.push(...(await countChange(db, shopId, tripId)));
  await Promise.all([
    ...counted.map(({ tripId, revision }) => tellOpenScreens(shopId, tripId, revision)),
    wakeFrozenPages(db, shopId, changed),
  ]);
}

/** The most charters one departure's change signals; a real course has a handful. */
const MAX_MARKED_CHARTERS_PER_CHANGE = 25;

/** Departures whose seats' training mark names a seat on this one; never throws. */
async function chartersMarkedOn(db: AppDb, shopId: string, tripId: string): Promise<string[]> {
  const enrollment = alias(bookings, "enrollment");
  try {
    const rows = await db
      .selectDistinct({ id: bookings.tripId })
      .from(bookings)
      .innerJoin(enrollment, eq(enrollment.id, bookings.trainingEnrollmentBookingId))
      .where(
        and(
          // Stated so the planner starts from `bookings_training_enrollment_idx` rather than the shop; stale statistics otherwise nest the shop's bookings against itself.
          isNotNull(bookings.trainingEnrollmentBookingId),
          eq(bookings.shopId, shopId),
          eq(enrollment.shopId, shopId),
          eq(enrollment.tripId, tripId),
          ne(bookings.tripId, tripId),
        ),
      )
      .orderBy(asc(bookings.tripId))
      .limit(MAX_MARKED_CHARTERS_PER_CHANGE);
    return rows.map((row) => row.id);
  } catch {
    return [];
  }
}

type Counted = { tripId: string; revision: number };

/** Web Push reaches frozen pages, which ask nothing (ADR 20260804-manifest-web-push); it swallows its own failures and coalesces bursts. */
async function wakeFrozenPages(db: AppDb, shopId: string, tripIds: Iterable<string>) {
  for (const tripId of tripIds) await pushManifestChanged(db, shopId, tripId);
}

/** The departure and its new number; empty, and logged, when the count could not be written. */
async function countChange(db: AppDb, shopId: string, tripId: string): Promise<Counted[]> {
  try {
    return await db
      .insert(manifestRevisions)
      .values({ shopId, tripId, revision: 1 })
      .onConflictDoUpdate({
        target: [manifestRevisions.shopId, manifestRevisions.tripId],
        set: { revision: sql`${manifestRevisions.revision} + 1` },
      })
      .returning({ tripId: manifestRevisions.tripId, revision: manifestRevisions.revision });
  } catch (error) {
    log("manifest_events.revision_unwritten", "warn", { tripId, code: errorCodeToken(error) });
    return [];
  }
}

/** ADR 20270102-live-channel-appsync: a screen this misses finds the change on its next ask. */
async function tellOpenScreens(shopId: string, tripId: string, revision: number): Promise<void> {
  try {
    const live = liveChannel(liveEnvironment());
    await live?.send(manifestChannel(shopId, tripId), JSON.stringify({ revision }));
  } catch (error) {
    log("manifest_events.live_unsent", "warn", { tripId, code: errorCodeToken(error) });
  }
}

export function manifestChannel(shopId: string, tripId: string): string {
  return `/manifest/${shopId}/${tripId}`;
}

/** Fan-out ceiling for one person-level change, so one review cannot write without end. */
const MAX_DEPARTURES_PER_PERSON_CHANGE = 25;

/**
 * Raise "roll call changed" for every live, unsailed departure this person holds a seat on, after a change about
 * them (card review, sighting, nitrox review, waiver), so a manifest's stale clearance cannot outlive the next
 * refresh. Never throws; call after the write commits.
 */
export async function publishManifestEventsForPerson(
  db: AppDb,
  shopId: string,
  personId: string,
  now: Date = nowDate(),
): Promise<void> {
  let departures: string[];
  try {
    const rows = await db
      .selectDistinct({ id: trips.id, startsAt: trips.startsAt })
      .from(bookings)
      .innerJoin(trips, eq(trips.id, bookings.tripId))
      .where(
        and(
          eq(bookings.shopId, shopId),
          eq(bookings.personId, personId),
          seatNotCancelled,
          eq(trips.shopId, shopId),
          eq(trips.status, "scheduled"),
          // A day of slack under "now": the exact sailed test is `hasSailed`,
          // applied below, so the buffer has one spelling.
          gte(trips.startsAt, new Date(now.getTime() - DAY_MS)),
        ),
      )
      .orderBy(...unshownOrder(asc(trips.startsAt), asc(trips.id)))
      .limit(MAX_DEPARTURES_PER_PERSON_CHANGE);
    departures = rows.filter((row) => !hasSailed(row.startsAt, now)).map((row) => row.id);
  } catch {
    return;
  }
  await publishManifestEvent(db, shopId, ...departures);
}
