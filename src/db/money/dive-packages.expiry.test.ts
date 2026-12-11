import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { orders, peopleWithRemoved, shops } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { createDivePackage, grantPackageEntitlements, listPackagesOnSale } from "./dive-packages";
import { upsertShopStripeAccount } from "./stripe-accounts";

const ctx = fileScopedShopContext();

async function soldInCozumel(validUntil: string) {
  const { db, shop } = ctx;
  await db.update(shops).set({ timezone: "America/Cancun" }).where(eq(shops.id, shop.id));
  const [person] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .limit(1);
  if (!person) throw new Error("seed missing a person");
  await upsertShopStripeAccount(db, shop.id, "acct_test");
  const pkg = await createDivePackage(db, {
    shopId: shop.id,
    name: "Year-end five",
    diveCount: 2,
    priceCents: 20_000,
    scope: "all",
    validUntil,
  });
  if (!pkg) throw new Error("package insert returned no row");
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.id,
      personId: person.id,
      createdByPersonId: person.id,
      status: "paid",
      paidAt: nowDate(),
      totalCents: 20_000,
      amountPaidCents: 20_000,
      currency: "usd",
      stripeAccountId: "acct_test",
      stripeCustomerId: "cus_test",
      stripeInvoiceId: "in_test",
    })
    .returning();
  if (!order) throw new Error("order insert returned no row");
  return { db, shop, person, pkg, order };
}

describe("a package's dives end on the shop's own last day", () => {
  it("stamps Cozumel's midnight after the end date on every dive", async () => {
    const { db, shop, person, pkg, order } = await soldInCozumel("2026-12-31");
    const granted = await grantPackageEntitlements(db, {
      shopId: shop.id,
      packageId: pkg.id,
      personId: person.id,
      orderId: order.id,
      diveCount: 2,
      validUntil: "2026-12-31",
    });
    expect(granted.map((row) => row.expiresAt)).toEqual([
      new Date("2027-01-01T05:00:00.000Z"),
      new Date("2027-01-01T05:00:00.000Z"),
    ]);
  });

  it("grants nothing for a shop that does not exist", async () => {
    const { db, person, pkg, order } = await soldInCozumel("2026-12-31");
    expect(
      await grantPackageEntitlements(db, {
        shopId: "00000000-0000-4000-8000-000000000000",
        packageId: pkg.id,
        personId: person.id,
        orderId: order.id,
        diveCount: 1,
        validUntil: "2026-12-31",
      }),
    ).toEqual([]);
  });

  it("still sells a package on the evening of its last Cozumel day", async () => {
    const { db, shop, pkg } = await soldInCozumel("2026-12-31");
    const lastEvening = new Date("2027-01-01T00:30:00Z");
    const onSale = await listPackagesOnSale(db, shop.id, lastEvening);
    expect(onSale.map((row) => row.id)).toContain(pkg.id);
  });
});
