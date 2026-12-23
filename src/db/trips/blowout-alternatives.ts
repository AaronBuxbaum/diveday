import { and, count, eq, getTableColumns, gt, inArray, isNull, lte, notInArray } from "drizzle-orm";
import { departuresMayBeAtSea } from "@/db/boarding/aboard-at-sea";
import { tripRequirementsFor } from "@/db/boarding/readiness";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { countWhere } from "@/db/platform/sql-values";
import { bookings, includingDeleted, trips, tripsWithDeleted } from "@/db/schema";
import {
  BLOWOUT_OFFER_HORIZON_DAYS,
  type BlowoutDiverContext,
  compareBlowoutOffers,
  qualifyingAlternatives,
} from "@/lib/trips/blowout";
import { departureUnderway } from "@/lib/trips/day-blowout";
import { seatNotCancelled, tripSellableSeatsSql } from "./trips-queries";
import { rollCallStartedOn } from "./trips-record";

/** Offers are current booking links, never a reservation of a seat or a pool. */
async function offerRows(
  db: DbExecutor,
  shopId: string,
  now: Date,
  excluded: readonly string[] = [],
) {
  return db
    .select({
      trip: getTableColumns(tripsWithDeleted),
      sellableCapacity: tripSellableSeatsSql(tripsWithDeleted),
      activeBookings: count(bookings.id),
      activeDivers: countWhere(eq(bookings.participantType, "diver")),
      started: rollCallStartedOn(tripsWithDeleted.id),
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
          eq(tripsWithDeleted.status, "scheduled"),
          gt(tripsWithDeleted.startsAt, now),
          lte(
            tripsWithDeleted.startsAt,
            new Date(now.getTime() + BLOWOUT_OFFER_HORIZON_DAYS * 86400000),
          ),
          excluded.length ? notInArray(tripsWithDeleted.id, [...excluded]) : undefined,
        ),
        isNull(tripsWithDeleted.deletedAt),
      ),
    )
    .groupBy(tripsWithDeleted.id);
}

/** Only this shop's existing non-course shore/pool ids can become durable preference intent. */
export async function scopedNonBoatPreferenceIds(
  db: DbExecutor,
  shopId: string,
  submitted: readonly string[],
  excluded: readonly string[],
): Promise<string[] | null> {
  if (!submitted.length) return [];
  const unique = [...new Set(submitted)];
  const rows = await db
    .select({
      id: tripsWithDeleted.id,
      diveMode: tripsWithDeleted.diveMode,
      courseId: tripsWithDeleted.courseId,
      deletedAt: tripsWithDeleted.deletedAt,
    })
    .from(includingDeleted(tripsWithDeleted))
    .where(and(eq(tripsWithDeleted.shopId, shopId), inArray(tripsWithDeleted.id, unique)));
  if (rows.length !== unique.length) return null;
  const valid = new Set(
    rows
      .filter(
        (row) =>
          !row.deletedAt &&
          !row.courseId &&
          (row.diveMode === "shore" || row.diveMode === "pool") &&
          !excluded.includes(row.id),
      )
      .map((row) => row.id),
  );
  return unique.filter((id) => valid.has(id));
}

/** Same-call exclusions survive resumption; never store foreign source identities. */
export async function scopedWeatherCallTripIds(
  db: DbExecutor,
  shopId: string,
  submitted: readonly string[],
) {
  if (!submitted.length) return [];
  const rows = await db
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.shopId, shopId), inArray(trips.id, [...submitted])));
  return rows.map((row) => row.id);
}

export type NonBoatOfferOption = {
  id: string;
  title: string;
  startsAt: Date;
  diveMode: "shore" | "pool";
  available: number;
};
/** The staff picker's options; diver-specific admission is rechecked at send and final booking. */
export async function listNonBoatOfferOptions(
  db: DbExecutor,
  shopId: string,
  now: Date,
  excluded: readonly string[] = [],
): Promise<NonBoatOfferOption[]> {
  const rows = await offerRows(db, shopId, now, excluded);
  const open = rows.flatMap(({ trip, started, sellableCapacity, activeBookings }) =>
    trip.courseId ||
    (trip.diveMode !== "shore" && trip.diveMode !== "pool") ||
    activeBookings >= sellableCapacity ||
    departureUnderway({ startsAt: trip.startsAt, rollCallStarted: started }, now)
      ? []
      : [
          {
            id: trip.id,
            title: trip.title,
            startsAt: trip.startsAt,
            diveMode: trip.diveMode,
            available: sellableCapacity - activeBookings,
          },
        ],
  );
  const atSea = await departuresMayBeAtSea(db, {
    shopId,
    departures: open.map(({ id, startsAt }) => ({ tripId: id, startsAt })),
    now,
  });
  const options = open.filter((option) => !atSea.has(option.id));
  return options.sort(
    (a, b) =>
      a.startsAt.getTime() - b.startsAt.getTime() ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
}

/** Live resources/requirements per recipient, one read of each for every candidate departure. */
export async function currentBlowoutOffers(
  db: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    now: Date;
    diver: BlowoutDiverContext;
    preferredTripIds: readonly string[];
    alsoCalled: readonly string[];
  },
) {
  const rows = await offerRows(db, input.shopId, input.now, [input.tripId, ...input.alsoCalled]);
  rows.sort((a, b) => compareBlowoutOffers(a.trip, b.trip, input.preferredTripIds));
  const open = rows.filter(
    (row) =>
      !row.trip.courseId &&
      !departureUnderway({ startsAt: row.trip.startsAt, rollCallStarted: row.started }, input.now),
  );
  const [atSea, requirements] = await queryAll(db, [
    () =>
      departuresMayBeAtSea(db, {
        shopId: input.shopId,
        departures: open.map(({ trip }) => ({ tripId: trip.id, startsAt: trip.startsAt })),
        now: input.now,
      }),
    () =>
      tripRequirementsFor(
        db,
        input.shopId,
        open.map(({ trip }) => trip.id),
      ),
  ]);
  const candidates = open.flatMap(({ trip, sellableCapacity, activeBookings, activeDivers }) =>
    atSea.has(trip.id)
      ? []
      : [
          {
            ...trip,
            capacity: sellableCapacity,
            activeBookings,
            activeDivers,
            courseSession: false,
            requirement: requirements.own.get(trip.id) ?? null,
            siteRequirement: requirements.site.get(trip.id) ?? null,
          },
        ],
  );
  const offered = new Set(
    qualifyingAlternatives({
      cancelledTripId: input.tripId,
      now: input.now,
      candidates,
      diver: input.diver,
      preferredTripIds: input.preferredTripIds,
    }),
  );
  return candidates
    .filter(({ id }) => offered.has(id))
    .map(({ id, title, startsAt }) => ({ id, title, startsAt }));
}
