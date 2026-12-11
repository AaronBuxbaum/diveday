import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, peopleWithRemoved, personRoles } from "@/db/schema";
import { anonymizeDiver } from "@/features/records/anonymize";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";

/**
 * A retried erasure reports success. The record's name is already redacted on
 * the second call, so the typed-name confirmation that guarded the first call
 * cannot match it, and must not turn a finished erasure into a refusal.
 */
const ctx = fileScopedShopContext();

describe("anonymizeDiver retried with its public confirmation", () => {
  it("reports the erasure as already done, not as a name mismatch", async () => {
    const { db, shop } = ctx;
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    const [diver] = await db
      .select({ personId: bookings.personId, name: peopleWithRemoved.fullName })
      .from(bookings)
      .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, bookings.personId))
      .where(and(eq(bookings.shopId, shop.id), ne(bookings.status, "cancelled")))
      .orderBy(bookings.id)
      .limit(1);
    if (!owner || !diver) throw new Error("expected a seeded owner and booking");
    await db
      .update(peopleWithRemoved)
      .set({ deletedAt: nowDate() })
      .where(eq(peopleWithRemoved.id, diver.personId));
    const input = {
      shopId: shop.id,
      personId: diver.personId,
      actorPersonId: owner.id,
      confirmation: { name: diver.name, requireDeleted: true as const },
    };
    expect(await anonymizeDiver(db, input)).toMatchObject({ ok: true, alreadyAnonymized: false });
    expect(await anonymizeDiver(db, input)).toMatchObject({ ok: true, alreadyAnonymized: true });
  });
});
