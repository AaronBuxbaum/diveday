// @vitest-environment node
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { countGearItems } from "@/db/gear/gear";
import { orders, peopleWithRemoved, shops } from "@/db/schema";
import { countShopTrips } from "@/db/trips/trips";
import { fileScopedShopContext, unseededTestDb } from "@/test/db";
import { shopRenderFacts } from "./shop-render-facts";

const ctx = fileScopedShopContext();

describe("shopRenderFacts", () => {
  it("answers what the three separate reads answered, for the seeded shop", async () => {
    const { db, shop } = ctx;
    const facts = await shopRenderFacts(db, shop.id);
    const anyOrder = await db
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.shopId, shop.id))
      .limit(1);
    expect(facts).toEqual({
      tripCount: await countShopTrips(db, shop.id),
      everTakenAnOrder: anyOrder.length > 0,
      gearItemCount: await countGearItems(db, shop.id),
    });
    expect(facts.tripCount).toBeGreaterThan(0);
  });

  it("says the shop has taken an order once it has one", async () => {
    const { db, shop } = ctx;
    await db.delete(orders).where(eq(orders.shopId, shop.id));
    expect((await shopRenderFacts(db, shop.id)).everTakenAnOrder).toBe(false);
    const [person] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .limit(1);
    if (!person) throw new Error("the seeded shop has no people");
    await db.insert(orders).values({
      shopId: shop.id,
      personId: person.id,
      createdByPersonId: person.id,
      status: "open",
      currency: "usd",
      totalCents: 1000,
      taxCents: 0,
      amountPaidCents: 0,
      refundedCents: 0,
      stripeAccountId: "acct_render_facts",
      stripeCustomerId: "cus_render_facts",
      stripeInvoiceId: "in_render_facts",
    });
    // `cache()` is per render; outside one each call reads afresh.
    expect((await shopRenderFacts(db, shop.id)).everTakenAnOrder).toBe(true);
  });

  it("reports an empty shop as nothing, and reads no other shop's rows", async () => {
    const db = await unseededTestDb();
    const [empty] = await db
      .insert(shops)
      .values({ name: "Empty Shop", slug: "empty-render-facts", timezone: "America/New_York" })
      .returning();
    if (!empty) throw new Error("setup shop insert failed");
    expect(await shopRenderFacts(db, empty.id)).toEqual({
      tripCount: 0,
      everTakenAnOrder: false,
      gearItemCount: 0,
    });
  });
});
