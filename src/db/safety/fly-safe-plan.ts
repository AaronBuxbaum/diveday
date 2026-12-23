import { and, asc, eq, gt } from "drizzle-orm";
import { diveDaysBefore } from "@/db/after-the-dive/executed-dives";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { bookings, trips, tripsWithDeleted } from "@/db/schema";
import { diveDay } from "@/db/trips/dive-days";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import {
  DEFAULT_FLY_SAFE_HOURS,
  type PlannedFlySafe,
  type PlannedFlySafeInput,
  plannedFlySafeFrom,
} from "@/lib/safety/fly-safe";

/**
 * **When a diver may fly home, read before the boat sails**. The rule is
 * `plannedFlySafeFrom`'s; this gathers the two facts
 * about a person it needs: a dive day with this shop in the lookback window
 * (the same reader the recap asks, `diveDaysBefore`, which counts a booked
 * earlier day as well as a sailed one), and this person's next seat with the
 * shop after this departure.
 *
 * Only a diver's seat answers. A snorkeler or a rider never goes under, and
 * DAN's preflight interval is about dives.
 */
type PlannedFlySafeQuery = {
  shop: { id: string };
  personId: string | null;
  participantType: ParticipantType;
  detail: { shop: { timezone: string }; trip: { id: string; startsAt: Date } };
};

export async function readPlannedFlySafe(
  db: DbExecutor,
  input: PlannedFlySafeQuery,
): Promise<PlannedFlySafe | null> {
  return (await gatherPlannedFlySafe(db, input))?.plan ?? null;
}

/**
 * **The night-before reminder's fly-safe hours**
 * (H-20261022-reminder-fly-safe-in: the rule in hours, never a clock time). The
 * same plan `/ready` reads, said only when this departure is the diver's
 * last seat with the shop: a diver with any later boat reads it on that
 * boat's reminder instead. Null whenever the plan is (a snorkeler or rider,
 * past no-decompression limits, no scheduled end), as the recap is silent.
 */
export async function readReminderFlySafeHours(
  db: DbExecutor,
  input: PlannedFlySafeQuery & { personId: string },
): Promise<number | null> {
  const gathered = await gatherPlannedFlySafe(db, input);
  if (!gathered?.plan || gathered.nextDiveStartsAt) return null;
  return gathered.plan.hours;
}

type SeatHistory = Pick<
  PlannedFlySafeInput,
  "divedRecently" | "decompressionRecently" | "nextDiveStartsAt"
>;

const UNKNOWN_HISTORY: SeatHistory = { divedRecently: "unknown", nextDiveStartsAt: null };

async function readDiverHistory(
  db: DbExecutor,
  input: PlannedFlySafeQuery & { personId: string },
): Promise<SeatHistory> {
  const { personId } = input;
  const shopId = input.shop.id;
  const { startsAt } = input.detail.trip;
  const [recent, next] = await queryAll(db, [
    () => diveDaysBefore(db, shopId, [personId], startsAt, input.detail.shop.timezone),
    () =>
      db
        .select({ startsAt: tripsWithDeleted.startsAt })
        .from(bookings)
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
        .where(
          and(
            eq(bookings.shopId, shopId),
            eq(tripsWithDeleted.shopId, shopId),
            eq(bookings.personId, personId),
            eq(bookings.participantType, "diver"),
            gt(tripsWithDeleted.startsAt, startsAt),
            // The one dive-day rule (`src/db/trips/dive-days.ts`): a live seat, not
            // cancelled or a no-show, on a live departure still scheduled.
            diveDay(tripsWithDeleted),
          ),
        )
        .orderBy(
          asc(tripsWithDeleted.startsAt),
          asc(tripsWithDeleted.title),
          asc(tripsWithDeleted.id),
        )
        .limit(1),
  ]);
  return {
    divedRecently: recent.dived.has(personId),
    decompressionRecently: recent.decompression.has(personId),
    nextDiveStartsAt: next[0]?.startsAt ?? null,
  };
}

async function gatherPlannedFlySafe(
  db: DbExecutor,
  input: PlannedFlySafeQuery,
): Promise<{ plan: PlannedFlySafe | null; nextDiveStartsAt: Date | null } | null> {
  const { personId, detail } = input;
  if (input.participantType !== "diver") return null;

  const [tripRows, history] = await queryAll(db, [
    () =>
      db
        .select({
          endsAt: trips.endsAt,
          plannedDives: trips.plannedDives,
          exceedsNoDecoLimits: trips.exceedsNoDecoLimits,
        })
        .from(trips)
        .where(and(eq(trips.id, detail.trip.id), eq(trips.shopId, input.shop.id)))
        .limit(1),
    async () =>
      personId === null ? UNKNOWN_HISTORY : readDiverHistory(db, { ...input, personId }),
  ]);
  const row = tripRows[0];
  if (!row) return null;
  const plan = plannedFlySafeFrom({ ...row, ...history, hours: DEFAULT_FLY_SAFE_HOURS });
  return { plan, nextDiveStartsAt: history.nextDiveStartsAt };
}
