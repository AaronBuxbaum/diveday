import { and, asc, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { asBoolean } from "@/db/platform/sql-values";
import {
  includingRemoved,
  people,
  peopleWithRemoved,
  recoveryActivities,
  recoveryActivityOffers,
  recoveryActivityParticipants,
} from "@/db/schema";
import { isUuid } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
export async function readRecoveryActivities(db: DbExecutor, shopId: string, blowoutId: string) {
  const activities = await db
    .select()
    .from(recoveryActivities)
    .where(
      and(
        eq(recoveryActivities.shopId, shopId),
        eq(recoveryActivities.blowoutId, blowoutId),
        isNull(recoveryActivities.deletedAt),
      ),
    )
    .orderBy(
      asc(recoveryActivities.startsAt),
      asc(recoveryActivities.title),
      asc(recoveryActivities.id),
    );
  if (activities.length === 0) return [];
  const activityIds = activities.map((activity) => activity.id);
  const coordinatorIds = [...new Set(activities.map((activity) => activity.coordinatorPersonId))];
  const firstStart = new Date(Math.min(...activities.map(({ startsAt }) => startsAt.getTime())));
  const lastEnd = new Date(Math.max(...activities.map(({ endsAt }) => endsAt.getTime())));
  const offers = await db
    .select()
    .from(recoveryActivityOffers)
    .where(
      and(
        eq(recoveryActivityOffers.shopId, shopId),
        inArray(recoveryActivityOffers.activityId, activityIds),
      ),
    );
  const participants = await db
    .select({
      participant: recoveryActivityParticipants,
      available:
        sql`${peopleWithRemoved.deletedAt} is null and ${peopleWithRemoved.anonymizedAt} is null`.mapWith(
          asBoolean,
        ),
    })
    .from(recoveryActivityParticipants)
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(
        eq(peopleWithRemoved.id, recoveryActivityParticipants.personId),
        eq(peopleWithRemoved.shopId, shopId),
      ),
    )
    .where(
      and(
        eq(recoveryActivityParticipants.shopId, shopId),
        inArray(recoveryActivityParticipants.activityId, activityIds),
      ),
    );
  const coordinators = await db
    .select({ id: people.id, name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.shopId, shopId),
        inArray(people.id, coordinatorIds),
        isNull(people.anonymizedAt),
      ),
    );
  const coordinating = await db
    .select({
      id: recoveryActivities.id,
      title: recoveryActivities.title,
      coordinatorPersonId: recoveryActivities.coordinatorPersonId,
      startsAt: recoveryActivities.startsAt,
      endsAt: recoveryActivities.endsAt,
    })
    .from(recoveryActivities)
    .where(
      and(
        eq(recoveryActivities.shopId, shopId),
        eq(recoveryActivities.status, "scheduled"),
        isNull(recoveryActivities.deletedAt),
        inArray(recoveryActivities.coordinatorPersonId, coordinatorIds),
        lt(recoveryActivities.startsAt, lastEnd),
        gt(recoveryActivities.endsAt, firstStart),
      ),
    );
  const offersOf = Map.groupBy(offers, (offer) => offer.activityId);
  const participantsOf = Map.groupBy(participants, (row) => row.participant.activityId);
  const nameOf = new Map(coordinators.map((person) => [person.id, person.name]));
  return activities.map((activity) => {
    const roster = participantsOf.get(activity.id) ?? [];
    return {
      ...activity,
      conflicts: coordinating
        .filter(
          (other) =>
            other.id !== activity.id &&
            other.coordinatorPersonId === activity.coordinatorPersonId &&
            other.startsAt < activity.endsAt &&
            other.endsAt > activity.startsAt,
        )
        .map(({ id, title }) => ({ id, title })),
      coordinatorName: nameOf.get(activity.coordinatorPersonId) ?? null,
      offers: offersOf.get(activity.id) ?? [],
      participants: roster,
      confirmed:
        activity.status === "scheduled"
          ? roster.filter((row) => row.participant.status === "confirmed").length
          : 0,
    };
  });
}
/** Public context only: never returns people, coordinator identity, offers, or roster. */
export async function publicRecoveryActivity(db: DbExecutor, shopId: string, activityId: string) {
  if (!isUuid(activityId)) return null;
  const [activity] = await db
    .select({
      id: recoveryActivities.id,
      title: recoveryActivities.title,
      startsAt: recoveryActivities.startsAt,
      endsAt: recoveryActivities.endsAt,
      location: recoveryActivities.location,
    })
    .from(recoveryActivities)
    .where(
      and(
        eq(recoveryActivities.shopId, shopId),
        eq(recoveryActivities.id, activityId),
        eq(recoveryActivities.status, "scheduled"),
        isNull(recoveryActivities.deletedAt),
        gt(recoveryActivities.startsAt, nowDate()),
        sql`exists (select 1 from ${recoveryActivityOffers} where ${recoveryActivityOffers.shopId} = ${shopId} and ${recoveryActivityOffers.activityId} = ${recoveryActivities.id})`,
      ),
    );
  return activity ?? null;
}
