import { and, asc, eq, gt, isNull, lt, ne, sql } from "drizzle-orm";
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
  const result: Awaited<ReturnType<typeof withRoster>>[] = [];
  for (const activity of activities) result.push(await withRoster(db, shopId, activity));
  return result;
}
async function withRoster(
  db: DbExecutor,
  shopId: string,
  activity: typeof recoveryActivities.$inferSelect,
) {
  const offers = await db
    .select()
    .from(recoveryActivityOffers)
    .where(
      and(
        eq(recoveryActivityOffers.shopId, shopId),
        eq(recoveryActivityOffers.activityId, activity.id),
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
        eq(recoveryActivityParticipants.activityId, activity.id),
      ),
    );
  const [coordinator] = await db
    .select({ name: people.fullName })
    .from(people)
    .where(
      and(
        eq(people.shopId, shopId),
        eq(people.id, activity.coordinatorPersonId),
        isNull(people.anonymizedAt),
      ),
    );
  const conflicts = await db
    .select({ id: recoveryActivities.id, title: recoveryActivities.title })
    .from(recoveryActivities)
    .where(
      and(
        eq(recoveryActivities.shopId, shopId),
        ne(recoveryActivities.id, activity.id),
        eq(recoveryActivities.status, "scheduled"),
        isNull(recoveryActivities.deletedAt),
        eq(recoveryActivities.coordinatorPersonId, activity.coordinatorPersonId),
        lt(recoveryActivities.startsAt, activity.endsAt),
        gt(recoveryActivities.endsAt, activity.startsAt),
      ),
    );
  return {
    ...activity,
    conflicts,
    coordinatorName: coordinator?.name ?? null,
    offers,
    participants,
    confirmed:
      activity.status === "scheduled"
        ? participants.filter((row) => row.participant.status === "confirmed").length
        : 0,
  };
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
