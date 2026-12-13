import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { bookings, cards, peopleWithRemoved } from "@/db/schema";
import { seededShopContext } from "@/test/db";
import { countShopScoped, readScoped } from "./scoped-read";

/**
 * The read list both export bundles go through. What matters about it is the
 * scoping — a read through it can never return another shop's or another
 * person's row — and that it reads in the entry's order; the bundles' own
 * contents are `index.test.ts`'s and `bundle.snapshot.test.ts`'s.
 */
describe("the export read list", () => {
  it("reads one shop's rows, in the entry's order, and nothing for another shop", async () => {
    const { db, shop } = await seededShopContext();
    const rows = await readScoped(db, "people", { kind: "shop", shopId: shop.id });
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.every((row) => row.shopId === shop.id)).toBe(true);
    const expected = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .orderBy(asc(peopleWithRemoved.createdAt), asc(peopleWithRemoved.id));
    expect(rows.map((row) => row.id)).toEqual(expected.map((row) => row.id));
    expect(await countShopScoped(db, "people", shop.id)).toBe(rows.length);

    expect(await readScoped(db, "people", { kind: "shop", shopId: randomUUID() })).toEqual([]);
    expect(await countShopScoped(db, "people", randomUUID())).toBe(0);
  });

  it("reads one person's rows only inside their own shop", async () => {
    const { db, shop } = await seededShopContext();
    const [card] = await db
      .select({ personId: cards.personId })
      .from(cards)
      .where(and(eq(cards.kind, "level"), eq(cards.shopId, shop.id)))
      .limit(1);
    if (!card) throw new Error("seed has no certification");

    const diver = (shopId: string) =>
      ({ kind: "diver", shopId, personId: card.personId, bookingIds: [] }) as const;
    const rows = await readScoped(db, "cards", diver(shop.id));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.personId === card.personId && row.shopId === shop.id)).toBe(
      true,
    );
    // The right person under the wrong shop is nobody.
    expect(await readScoped(db, "cards", diver(randomUUID()))).toEqual([]);
  });

  it("reads by the diver's bookings, and skips the query when there are none", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const seats = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(eq(bookings.shopId, shop.id))
      .limit(50);
    const bookingIds = seats.map((seat) => seat.id);
    const diver = (shopId: string, ids: string[]) =>
      ({ kind: "diver", shopId, personId: randomUUID(), bookingIds: ids }) as const;
    const rows = await readScoped(db, "bookingPaymentEvents", diver(shop.id, bookingIds));
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => bookingIds.includes(row.bookingId))).toBe(true);
    expect(await readScoped(db, "bookingPaymentEvents", diver(randomUUID(), bookingIds))).toEqual(
      [],
    );

    const noQuery = {
      select: () => {
        throw new Error("an empty booking list must not reach the database");
      },
    } as unknown as typeof db;
    expect(await readScoped(noQuery, "bookingPaymentEvents", diver(shop.id, []))).toEqual([]);
  });

  it("refuses to read a shop-only table for a diver, rather than widening to the shop", async () => {
    const { db, shop } = await seededShopContext();
    const scope = {
      kind: "diver",
      shopId: shop.id,
      personId: randomUUID(),
      bookingIds: [],
    } as const;
    // @ts-expect-error `people` has no person or booking scope, so a diver cannot read it.
    await expect(readScoped(db, "people", scope)).rejects.toThrow(/no diver scope/);
  });
});
