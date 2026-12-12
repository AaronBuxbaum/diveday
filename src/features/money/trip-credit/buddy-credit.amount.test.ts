import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createPerson } from "@/db/people/people";
import {
  bookingReferrals,
  bookings,
  shops,
  tripCreditEntries,
  tripsWithDeleted,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { refusedBy } from "@/test/other-shop";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import { grantBuddyCredits } from "./buddy-credit";

const ctx = fileScopedShopContext();

async function referralBackYesterday() {
  const { db, shop, booking } = await tripCreditTestFixture(ctx.db);
  const friend = await createPerson(db, {
    shopId: shop.id,
    fullName: "Brought Friend",
    email: `${randomUUID()}@example.com`,
    phone: null,
    origin: "counter",
  });
  const endsAt = new Date(nowDate().getTime() - 86_400_000);
  const [past] = await db
    .insert(tripsWithDeleted)
    .values({
      shopId: shop.id,
      title: "Yesterday's reef",
      startsAt: new Date(endsAt.getTime() - 3 * 3_600_000),
      endsAt,
      capacity: 8,
    })
    .returning();
  const [seat] = await db
    .insert(bookings)
    .values({ shopId: shop.id, tripId: past.id, personId: friend.id, bookedAs: "diver" })
    .returning();
  await db
    .insert(bookingReferrals)
    .values({ shopId: shop.id, bookingId: seat.id, referredByBookingId: booking.id });
  return { db, shop };
}

describe("the buddy credit amount a grant reads from the shop", () => {
  it("is never negative or past the cap: shops_buddy_credit_cents_range refuses it", async () => {
    const { db, shop } = await referralBackYesterday();
    for (const amount of [-1, 1_000_001]) {
      await refusedBy(
        db,
        "shops_buddy_credit_cents_range",
        sql`update shops set buddy_credit_cents = ${amount} where id = ${shop.id}`,
      );
    }
  });

  it("grants nothing at zero: a credit of nothing is no credit", async () => {
    const { db, shop } = await referralBackYesterday();
    await db.update(shops).set({ buddyCreditCents: 0 }).where(eq(shops.id, shop.id));

    expect(await grantBuddyCredits(db, { now: nowDate() })).toEqual({
      granted: 0,
      busy: 0,
      skipped: 0,
    });
    expect(
      await db.select().from(tripCreditEntries).where(eq(tripCreditEntries.shopId, shop.id)),
    ).toEqual([]);
  });
});
