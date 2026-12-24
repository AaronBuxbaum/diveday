import { and, asc, eq, inArray } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import { includingRemoved, peopleWithRemoved } from "@/db/schema";

/**
 * Lock these people, in id order, against every other writer and against new rows naming them.
 *
 * An insert that names a person holds `FOR KEY SHARE` on them until it commits, and only
 * `FOR UPDATE` waits for it. Erasure and a merge must see every such row, or one stays behind
 * naming the person they just emptied. Everything else locks a person `for no key update`
 * (`scripts/check-db-concurrency.mjs`), which lets a booking or a roll-call tap through.
 */
export function lockPeopleAgainstNewReferences(
  tx: AppTransaction,
  shopId: string,
  personIds: string[],
) {
  return tx
    .select()
    .from(includingRemoved(peopleWithRemoved))
    .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, personIds)))
    .orderBy(asc(peopleWithRemoved.id))
    .for("update");
}
