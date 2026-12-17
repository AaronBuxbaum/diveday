import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { shops } from "@/db/schema";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { listShopStaff } from "@/features/accounts/staff-accounts";
import { fileScopedShopContext } from "@/test/db";
import { findElements } from "@/test/jsx-inspect";
import { PaymentsSetupCard } from "./_components/PaymentsSetupCard";

const ctx = fileScopedShopContext();

// The page is invoked directly, outside Next's request scope, so the three
// things that only exist inside one are stubbed (as in ./page.test.tsx).

import { signInAsPerson } from "@/test/harness";
import OrdersIndexPage from "./page";

/** The Orders index as the seeded owner sees it, after `prepare` has run. */
async function ownerOrders(prepare?: (db: AppDb, shopId: string) => Promise<void>) {
  const db = ctx.db;
  const shop = await getShopBySlug(db, "blue-mantis");
  if (!shop) throw new Error("demo shop missing");
  const owner = (await listShopStaff(db, shop.id)).find((staff) => staff.roles.includes("owner"));
  if (!owner) throw new Error("the seed has no owner");
  if (prepare) await prepare(db, shop.id);
  await signInAsPerson(owner.personId, { claims: { roles: owner.roles } });
  return OrdersIndexPage({
    params: Promise.resolve({ shopSlug: shop.slug }),
    searchParams: Promise.resolve({}),
  });
}

/** **The demo opens on its orders, not on a setup ask**. */
describe("the payments setup card", () => {
  it("is not shown on the demo shop", async () => {
    expect(findElements(await ownerOrders(), PaymentsSetupCard)).toHaveLength(0);
  });

  it("asks a real shop with no payments connected", async () => {
    const page = await ownerOrders(async (db, shopId) => {
      await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shopId));
    });
    expect(findElements(page, PaymentsSetupCard)).toHaveLength(1);
  });
});
