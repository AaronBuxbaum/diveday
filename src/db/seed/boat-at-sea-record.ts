import { and, eq, isNull } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  buddyTeamEvents,
  buddyTeamMembers,
  executedDives,
  includingRemoved,
  peopleWithRemoved,
  preDepartureCheckEvents,
  preDepartureChecklistItems,
  type TripAssignmentRole,
  tripDives,
  type tripsWithDeleted,
} from "@/db/schema";
import type { RollCallCheckpoint } from "@/lib/boarding/roll-call";
import { nowDate } from "@/lib/time/clock";
import type { DemoAtSeaDeparture, DemoFinishedDuskDeparture } from "./clock";
import { withDemoCrewEvidence } from "./crew-evidence";
import { seedRollCallEvidence } from "./roll-call-evidence";

/**
 * The buddy teams the guides formed at the dock, by seat: four pairs and a
 * trio. The last pair is the one still down.
 */
const TEAMS: readonly (readonly number[])[] = [
  [0, 1],
  [2, 3],
  [4, 5],
  [6, 7, 8],
  [9, 10],
];

/** Minutes before `now` each team of dive 2 was counted back aboard; the last is still down. */
const SURFACED_BEFORE_NOW_MIN = [12, 9, 6, 3] as const;

/**
 * How many teams the first guide leads: the first three, six divers at the
 * shop's six to one. She surfaces with the third; the trio and the last pair
 * are the second guide's five, the trio sent up ahead of her.
 */
const FIRST_GUIDE_TEAMS = 3;

/** How long after the last count the last pair and their guide come up the ladder. */
export const LAST_PAIR_UP_AFTER_LAST_COUNT_MIN = 4;
export type AtSeaDiver = { personId: string; fullName: string; bookingId: string };

type AtSeaRecord = {
  shopId: string;
  trip: typeof tripsWithDeleted.$inferSelect;
  plan: DemoAtSeaDeparture | DemoFinishedDuskDeparture;
  divers: AtSeaDiver[];
  crew: { personId: string; tripRole: TripAssignmentRole }[];
  captainId: string;
  depthOf: (depth: { feet: number; meters: number }) => number;
  dives: { site: string; maxDepth: { feet: number; meters: number } }[];
  diveOneSiteId: string | null;
};

const MINUTE_MS = 60_000;

/**
 * What the crew has written by now: the dock check, the buddy teams, the
 * counts at the dock and after dive 1, dive 1's log, and dive 2's count as far
 * as it has got, the last pair still to surface.
 */
export async function writeAtSeaRecord(db: DbExecutor, record: AtSeaRecord): Promise<void> {
  const now = nowDate();
  await checkBeforeSailing(db, record);
  await pairAtTheDock(db, record);
  await countTheDivers(db, record, now);
  await countTheCrew(db, record, now);
  await logTheDives(db, record);
}

async function checkBeforeSailing(
  db: DbExecutor,
  { shopId, trip, plan, captainId }: AtSeaRecord,
): Promise<void> {
  // The skipper's safety check, a quarter of an hour before the lines came off.
  const items = await db
    .select({ id: preDepartureChecklistItems.id })
    .from(preDepartureChecklistItems)
    .where(
      and(
        eq(preDepartureChecklistItems.shopId, shopId),
        isNull(preDepartureChecklistItems.deletedAt),
      ),
    )
    .orderBy(preDepartureChecklistItems.sortOrder);
  if (items.length > 0) {
    await db.insert(preDepartureCheckEvents).values(
      items.map((item, index) => ({
        shopId,
        tripId: trip.id,
        checklistItemId: item.id,
        recordedByPersonId: captainId,
        status: "checked" as const,
        occurredAt: new Date(plan.startsAt.getTime() - (15 - index) * MINUTE_MS),
      })),
    );
  }
}

async function pairAtTheDock(
  db: DbExecutor,
  { shopId, trip, plan, divers, crew, captainId }: AtSeaRecord,
): Promise<void> {
  const guideId = crew.find((member) => member.tripRole === "divemaster")?.personId ?? captainId;
  // The guides pair the boat at the dock, ten MINUTE_MSs before she sails.
  const [guide] = await db
    .select({ fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(eq(peopleWithRemoved.id, guideId));
  for (const [index, seats] of TEAMS.entries()) {
    const members = seats.flatMap((seat) => (divers[seat] ? [divers[seat]] : []));
    if (members.length < 2) continue;
    const formedAt = new Date(plan.startsAt.getTime() - (10 + TEAMS.length - index) * MINUTE_MS);
    const pairId = crypto.randomUUID();
    await db.insert(buddyTeamMembers).values(
      members.map((member) => ({
        shopId,
        tripId: trip.id,
        pairId,
        bookingId: member.bookingId,
        pairedByPersonId: guideId,
        createdAt: formedAt,
      })),
    );
    await db.insert(buddyTeamEvents).values({
      shopId,
      tripId: trip.id,
      pairId,
      action: "formed",
      memberNames: members.map((member) => member.fullName).sort((a, b) => a.localeCompare(b)),
      recordedByPersonId: guide ? guideId : captainId,
      occurredAt: formedAt,
    });
  }
}

function diveTwoCountedAt(plan: AtSeaRecord["plan"], now: Date): Map<number, Date> {
  const surfacedAt = new Map<number, Date>();
  if ("finishedAt" in plan) {
    TEAMS.forEach((seats, index) => {
      const MINUTE_MSsBeforeClose = (TEAMS.length - 1 - index) * 5;
      const teamCountAt = new Date(
        plan.finishedAt.getTime() - MINUTE_MSsBeforeClose * MINUTE_MS - 10_000,
      );
      for (const seat of seats) surfacedAt.set(seat, teamCountAt);
    });
  } else {
    TEAMS.forEach((seats, index) => {
      const before = SURFACED_BEFORE_NOW_MIN[index];
      if (before === undefined) return;
      for (const seat of seats) surfacedAt.set(seat, new Date(now.getTime() - before * MINUTE_MS));
    });
  }
  return surfacedAt;
}

async function countTheDivers(
  db: DbExecutor,
  { shopId, trip, plan, divers, captainId }: AtSeaRecord,
  now: Date,
): Promise<void> {
  // The skipper counts every head as it comes up the ladder: everyone at the
  // dock, everyone after dive 1, and dive 2's count as far as it has got.
  const surfacedAt = diveTwoCountedAt(plan, now);
  const diverRows = divers.flatMap((diver, seat) => {
    const mark = (checkpoint: RollCallCheckpoint, occurredAt: Date) => ({
      shopId,
      tripId: trip.id,
      bookingId: diver.bookingId,
      recordedByPersonId: captainId,
      status: "boarded" as const,
      checkpoint,
      source: "live" as const,
      occurredAt: new Date(occurredAt.getTime() + seat * 1_000),
    });
    const back = surfacedAt.get(seat);
    return [
      mark("departure", plan.startsAt),
      mark("after_dive_1", plan.diveOne.countedAt),
      ...(back ? [mark("after_dive_2", back)] : []),
    ];
  });
  await seedRollCallEvidence(db, diverRows, { observesPrevious: false });
}

async function countTheCrew(
  db: DbExecutor,
  { shopId, trip, plan, divers, crew, captainId }: AtSeaRecord,
  now: Date,
): Promise<void> {
  // The crew counted at the same checkpoints. The skipper never left the
  // boat and the first guide came up with the last of her six; the second
  // guide is still down with the last pair, so a pair is never left in the
  // water unguided, and her own count stays open beside theirs.
  const firstGuideBack =
    "finishedAt" in plan
      ? new Date(plan.finishedAt.getTime() - 30_000)
      : new Date(now.getTime() - (SURFACED_BEFORE_NOW_MIN[FIRST_GUIDE_TEAMS - 1] ?? 6) * MINUTE_MS);
  const lastGuideId = crew.filter((member) => member.tripRole === "divemaster").at(-1)?.personId;
  await seedRollCallEvidence(
    db,
    await withDemoCrewEvidence(
      db,
      shopId,
      crew.flatMap((member, index) => {
        const counts: { checkpoint: RollCallCheckpoint; occurredAt: Date }[] = [
          { checkpoint: "departure", occurredAt: plan.startsAt },
          { checkpoint: "after_dive_1", occurredAt: plan.diveOne.countedAt },
          ...(member.personId === lastGuideId && !("finishedAt" in plan)
            ? []
            : [
                {
                  checkpoint: "after_dive_2" as const,
                  occurredAt:
                    "finishedAt" in plan && member.personId === lastGuideId
                      ? new Date(plan.finishedAt.getTime() - 15_000)
                      : firstGuideBack,
                },
              ]),
        ];
        return counts.map(({ checkpoint, occurredAt }) => ({
          shopId,
          tripId: trip.id,
          subjectKind: "crew" as const,
          crewPersonId: member.personId,
          recordedByPersonId: captainId,
          status: "boarded" as const,
          checkpoint,
          source: "live" as const,
          occurredAt: new Date(occurredAt.getTime() + (divers.length + index) * 1_000),
        }));
      }),
    ),
    { observesPrevious: false },
  );
}

async function logTheDives(db: DbExecutor, record: AtSeaRecord): Promise<void> {
  const { shopId, trip, plan, captainId, dives, depthOf, diveOneSiteId } = record;
  // Dive 1 is logged in both versions. A finished dusk departure also has the
  // second dive in its record; the active boat keeps it open until homecoming.
  const firstDive = dives[0];
  const executed = [
    {
      shopId,
      tripId: trip.id,
      diveNumber: 1,
      actualSiteId: diveOneSiteId,
      enteredAt: plan.diveOne.enteredAt,
      exitedAt: plan.diveOne.exitedAt,
      maxDepthMeters: firstDive ? depthOf(firstDive.maxDepth) : null,
      recordedByPersonId: captainId,
    },
  ];
  if ("finishedAt" in plan) {
    const secondDive = dives[1];
    const [plannedSecond] = await db
      .select({ diveSiteId: tripDives.diveSiteId })
      .from(tripDives)
      .where(and(eq(tripDives.tripId, trip.id), eq(tripDives.diveNumber, 2)));
    executed.push({
      shopId,
      tripId: trip.id,
      diveNumber: 2,
      actualSiteId: plannedSecond?.diveSiteId ?? null,
      enteredAt: plan.diveTwoEnteredAt,
      exitedAt: new Date(plan.finishedAt.getTime() - LAST_PAIR_UP_AFTER_LAST_COUNT_MIN * MINUTE_MS),
      maxDepthMeters: secondDive ? depthOf(secondDive.maxDepth) : null,
      recordedByPersonId: captainId,
    });
  }
  await db.insert(executedDives).values(executed);
}
