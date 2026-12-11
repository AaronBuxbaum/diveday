import { and, eq, ne } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, peopleWithRemoved, personRoles } from "@/db/schema";
import { anonymizeDiver } from "@/features/records/anonymize";
import { seededShopContext } from "@/test/db";

/**
 * Erasure reaches the dietary note. A diver's
 * lunch preference is their own words, said for one boat's galley; a diver who asks
 * to be forgotten takes it back, like the welcome consent beside it.
 */
describe("anonymizeDiver — the dietary note", () => {
  it("clears the diver's lunch preference", async () => {
    const { db, shop } = await seededShopContext();
    const [owner] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
      .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
      .limit(1);
    if (!owner) throw new Error("expected the seeded owner");
    const [booking] = await db
      .select({ id: bookings.id, personId: bookings.personId })
      .from(bookings)
      .where(and(eq(bookings.shopId, shop.id), ne(bookings.status, "cancelled")))
      .orderBy(bookings.id)
      .limit(1);
    if (!booking) throw new Error("expected a seeded booking");
    await db
      .update(bookings)
      .set({ dietaryNote: "no shellfish" })
      .where(eq(bookings.id, booking.id));

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: booking.personId,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    const [after] = await db
      .select({ dietaryNote: bookings.dietaryNote })
      .from(bookings)
      .where(eq(bookings.id, booking.id));
    expect(after?.dietaryNote).toBeNull();
  });
});
