import { and, eq, isNull } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import { includingRemoved, peopleWithRemoved, personRoles } from "@/db/schema";

/** The one real delete of a person (20260820-every-delete-is-soft): this request made it, and nothing names it. */
export async function takeBackUnnamedPerson(
  tx: AppTransaction,
  shopId: string,
  personId: string,
): Promise<void> {
  const unnamed = and(
    eq(peopleWithRemoved.id, personId),
    eq(peopleWithRemoved.shopId, shopId),
    isNull(peopleWithRemoved.email),
  );
  const [own] = await tx
    .select({ id: peopleWithRemoved.id })
    .from(includingRemoved(peopleWithRemoved))
    .where(unnamed);
  if (!own) return;
  await tx.delete(personRoles).where(eq(personRoles.personId, personId));
  await tx.delete(peopleWithRemoved).where(unnamed);
}
