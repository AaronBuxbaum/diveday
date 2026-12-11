import { and, eq, inArray, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import {
  boats,
  cards,
  diveSites,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  tripDives,
  tripRequirements,
  tripsWithDeleted,
} from "@/db/schema";
import { at } from "./clock";
import { HISTORY_DIVER_NAMES } from "./history";

/** The historical cohort existed before their first booking and card review. */
export async function seedHistoryTimeline(
  db: DbExecutor,
  shopId: string,
  staffIds: readonly string[],
): Promise<void> {
  const cohort = await db
    .select({ id: peopleWithRemoved.id, fullName: peopleWithRemoved.fullName })
    .from(includingRemoved(peopleWithRemoved))
    .where(
      and(
        eq(peopleWithRemoved.shopId, shopId),
        inArray(peopleWithRemoved.fullName, [...HISTORY_DIVER_NAMES]),
      ),
    );
  if (cohort.length) {
    // Keep their original cast ordering without consuming the shared seed tick,
    // in one statement for the cohort.
    const stamps = sql.join(
      cohort.map((person) => {
        const index = HISTORY_DIVER_NAMES.indexOf(person.fullName);
        const createdAt = new Date(at(-500, 10).getTime() + index * 1_000);
        return sql`(${person.id}::uuid, ${createdAt.toISOString()}::timestamptz)`;
      }),
      sql`, `,
    );
    await db.execute(sql`
      update ${peopleWithRemoved} set created_at = stamp.created_at
      from (values ${stamps}) as stamp(id, created_at)
      where ${peopleWithRemoved.shopId} = ${shopId} and ${peopleWithRemoved.id} = stamp.id`);
    await db
      .update(cards)
      .set({ createdAt: at(-450, 15) })
      .where(
        and(
          eq(cards.shopId, shopId),
          eq(cards.kind, "level"),
          inArray(
            cards.personId,
            cohort.map((person) => person.id),
          ),
        ),
      );
  }
  // These are the stable demo staff who author the back-filled shop records.
  if (staffIds.length) {
    await db
      .update(peopleWithRemoved)
      .set({ createdAt: at(-501, 9) })
      .where(
        and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, [...staffIds])),
      );
  }
  // The shop's own hulls and sites were in its register when those trips were planned.
  await db
    .update(boats)
    .set({ createdAt: at(-501, 9) })
    .where(eq(boats.shopId, shopId));
  await db
    .update(diveSites)
    .set({ createdAt: at(-501, 9) })
    .where(eq(diveSites.shopId, shopId));
  const history = await db
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(
      and(
        eq(tripsWithDeleted.shopId, shopId),
        eq(tripsWithDeleted.description, "Sailed. Kept in the log for the shop's monthly numbers."),
      ),
    );
  if (history.length) {
    const ids = history.map((trip) => trip.id);
    await db
      .update(tripsWithDeleted)
      .set({ createdAt: sql`${tripsWithDeleted.startsAt} - interval '35 days'` })
      .where(inArray(tripsWithDeleted.id, ids));
    await db
      .update(tripDives)
      .set({
        createdAt: sql`(select ${tripsWithDeleted.createdAt} from ${includingDeleted(tripsWithDeleted)} where ${tripsWithDeleted.id} = ${tripDives.tripId})`,
      })
      .where(inArray(tripDives.tripId, ids));
    await db
      .update(tripRequirements)
      .set({
        createdAt: sql`(select ${tripsWithDeleted.createdAt} from ${includingDeleted(tripsWithDeleted)} where ${tripsWithDeleted.id} = ${tripRequirements.tripId})`,
      })
      .where(inArray(tripRequirements.tripId, ids));
  }
}
