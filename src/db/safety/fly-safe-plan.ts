import { and, asc, eq, gt } from "drizzle-orm";
import { diveDaysBeforeEach } from "@/db/after-the-dive/executed-dives";
import type { DbExecutor } from "@/db/client";
import { inLongList, queryAll } from "@/db/platform/query-helpers";
import { bookings, trips, tripsWithDeleted } from "@/db/schema";
import { diveDay } from "@/db/trips/dive-days";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import {
  DEFAULT_FLY_SAFE_HOURS,
  type PlannedFlySafe,
  plannedFlySafeFrom,
  type UndatedFlySafe,
} from "@/lib/safety/fly-safe";

/**
 * **When a diver may fly home, read before the boat sails**. The rule is
 * `plannedFlySafeFrom`'s; this gathers the two facts
 * about a person it needs: a dive day with this shop in the lookback window
 * (the same reader the recap asks, `diveDaysBeforeEach`, which counts a booked
 * earlier day as well as a sailed one), and this person's next seat with the
 * shop after this departure.
 *
 * Only a diver's seat answers. A snorkeler or a rider never goes under, and
 * DAN's preflight interval is about dives.
 */
type PlannedFlySafeQuery = {
  shop: { id: string };
  person: { id: string };
  participantType: ParticipantType;
  detail: { shop: { timezone: string }; trip: { id: string; startsAt: Date } };
};

export async function readUnconfirmedFlySafe(
  db: DbExecutor,
  input: Omit<PlannedFlySafeQuery, "person">,
): Promise<UndatedFlySafe | null> {
  if (input.participantType !== "diver") return null;
  const [trip] = await db
    .select({ exceedsNoDecoLimits: trips.exceedsNoDecoLimits })
    .from(trips)
    .where(and(eq(trips.id, input.detail.trip.id), eq(trips.shopId, input.shop.id)))
    .limit(1);
  return trip && !trip.exceedsNoDecoLimits ? { hours: DEFAULT_FLY_SAFE_HOURS.repetitive } : null;
}

export async function readPlannedFlySafe(
  db: DbExecutor,
  input: PlannedFlySafeQuery,
): Promise<PlannedFlySafe | null> {
  const [gathered] = await gatherPlannedFlySafe(
    db,
    { id: input.shop.id, timezone: input.detail.shop.timezone },
    [
      {
        personId: input.person.id,
        participantType: input.participantType,
        trip: input.detail.trip,
      },
    ],
  );
  return gathered?.plan ?? null;
}

type FlySafeSeat = {
  personId: string;
  participantType: ParticipantType;
  trip: { id: string; startsAt: Date };
};

/**
 * **The night-before reminder's fly-safe hours**, one answer per seat in the order asked
 * (H-20261022-reminder-fly-safe-in: the rule in hours, never a clock time). The
 * same plan `/ready` reads, said only when this departure is the diver's
 * last seat with the shop: a diver with any later boat reads it on that
 * boat's reminder instead. Null whenever the plan is (a snorkeler or rider,
 * past no-decompression limits, no scheduled end), as the recap is silent.
 */
export async function readReminderFlySafeHours(
  db: DbExecutor,
  shop: { id: string; timezone: string },
  seats: readonly FlySafeSeat[],
): Promise<(number | null)[]> {
  const gathered = await gatherPlannedFlySafe(db, shop, seats);
  return gathered.map((seat) => (seat?.plan && !seat.nextDiveStartsAt ? seat.plan.hours : null));
}

async function gatherPlannedFlySafe(
  db: DbExecutor,
  shop: { id: string; timezone: string },
  seats: readonly FlySafeSeat[],
): Promise<({ plan: PlannedFlySafe | null; nextDiveStartsAt: Date | null } | null)[]> {
  const divers = seats.filter((seat) => seat.participantType === "diver");
  if (divers.length === 0) return seats.map(() => null);
  const earliest = new Date(Math.min(...divers.map((seat) => seat.trip.startsAt.getTime())));

  const [tripRows, recent, later] = await queryAll(db, [
    () =>
      db
        .select({
          id: trips.id,
          endsAt: trips.endsAt,
          plannedDives: trips.plannedDives,
          exceedsNoDecoLimits: trips.exceedsNoDecoLimits,
        })
        .from(trips)
        .where(
          and(
            inLongList(trips.id, [...new Set(divers.map((seat) => seat.trip.id))]),
            eq(trips.shopId, shop.id),
          ),
        ),
    () =>
      diveDaysBeforeEach(
        db,
        shop.id,
        divers.map((seat) => ({ personId: seat.personId, startsAt: seat.trip.startsAt })),
        shop.timezone,
      ),
    () =>
      db
        .select({ personId: bookings.personId, startsAt: tripsWithDeleted.startsAt })
        .from(bookings)
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
        .where(
          and(
            eq(bookings.shopId, shop.id),
            eq(tripsWithDeleted.shopId, shop.id),
            inLongList(bookings.personId, [...new Set(divers.map((seat) => seat.personId))]),
            eq(bookings.participantType, "diver"),
            gt(tripsWithDeleted.startsAt, earliest),
            // The one dive-day rule (`src/db/trips/dive-days.ts`): a live seat, not
            // cancelled or a no-show, on a live departure still scheduled.
            diveDay(tripsWithDeleted),
          ),
        )
        .orderBy(
          asc(tripsWithDeleted.startsAt),
          asc(tripsWithDeleted.title),
          asc(tripsWithDeleted.id),
        ),
  ]);
  const tripById = new Map(tripRows.map((row) => [row.id, row]));
  const laterByPerson = Map.groupBy(later, (row) => row.personId);
  const recentBySeat = new Map(divers.map((seat, index) => [seat, recent[index]]));

  return seats.map((seat) => {
    const row = tripById.get(seat.trip.id);
    const before = recentBySeat.get(seat);
    if (!row || !before) return null;
    const next = laterByPerson
      .get(seat.personId)
      ?.find((dive) => dive.startsAt.getTime() > seat.trip.startsAt.getTime());
    const nextDiveStartsAt = next?.startsAt ?? null;
    const plan = plannedFlySafeFrom({
      plannedDives: row.plannedDives,
      endsAt: row.endsAt,
      divedRecently: before.dived,
      exceedsNoDecoLimits: row.exceedsNoDecoLimits,
      decompressionRecently: before.decompression,
      nextDiveStartsAt,
      hours: DEFAULT_FLY_SAFE_HOURS,
    });
    return { plan, nextDiveStartsAt };
  });
}
