import { and, eq, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { deals } from "@/db/schema";
import { fileScopedShopContext } from "@/test/db";
import { redirectedTo, signInAs } from "@/test/harness";
import { deletePromoAction, setPromoEnabledAction } from "./actions";

const ctx = fileScopedShopContext();

/**
 * Discount codes move real money off the shop's own Stripe account, so they are owner/manager work
 * (H-20260724-staff-role-reach, ADR 20260724-role-authorization). `promos/page.tsx` hides the
 * controls from everyone else, but hiding is not a gate — a form post from a captain's browser
 * reaches these actions all the same.
 */

/** The standing "REEF10" code seed/index.ts gives the demo shop. */
async function seededPromo(db: AppDb, shopId: string) {
  const [promo] = await db
    .select()
    .from(deals)
    .where(and(eq(deals.shopId, shopId), isNull(deals.tripId)))
    .orderBy(deals.code)
    .limit(1);
  if (!promo) throw new Error("seeded shop has no promo codes");
  return promo;
}

async function promoById(db: AppDb, promoId: string) {
  const [promo] = await db.select().from(deals).where(eq(deals.id, promoId));
  return promo ?? null;
}

async function context() {
  const { db, shop } = ctx;
  return { db, shop, promo: await seededPromo(db, shop.id) };
}

function withPromo(promoId: string, extra: Record<string, string> = {}) {
  const formData = new FormData();
  formData.set("promoId", promoId);
  for (const [key, value] of Object.entries(extra)) formData.set(key, value);
  return formData;
}

describe("turning a discount code on or off", () => {
  it("refuses a captain — a discount code is the shop's pricing, not deck work", async () => {
    const { db, shop, promo } = await context();
    await signInAs("captain");

    const to = await redirectedTo(() =>
      setPromoEnabledAction(withPromo(promo.id, { enable: "false" })),
    );

    expect(to).toBe(`/shop/${shop.slug}/promos?notice=not-authorized`);
    // The refusal is only worth anything if the row survived it.
    expect((await promoById(db, promo.id))?.status).toBe(promo.status);
  });

  it("lets an owner disable the code", async () => {
    const { db, shop, promo } = await context();
    await signInAs("owner");

    const to = await redirectedTo(() =>
      setPromoEnabledAction(withPromo(promo.id, { enable: "false" })),
    );

    expect(to).toBe(`/shop/${shop.slug}/promos?notice=disabled`);
    expect((await promoById(db, promo.id))?.status).toBe("disabled");
  });
});

describe("deleting a discount code", () => {
  it("refuses a captain and leaves the code in place", async () => {
    const { db, shop, promo } = await context();
    await signInAs("captain");

    const to = await redirectedTo(() => deletePromoAction(withPromo(promo.id)));

    expect(to).toBe(`/shop/${shop.slug}/promos?notice=not-authorized`);
    expect(await promoById(db, promo.id)).not.toBeNull();
  });
});

describe("the roles the gate trusts", () => {
  it("ignores an owner claim in the session and asks the database instead", async () => {
    // The session is a JWT minted at sign-in, so its roles can be stale — a demoted staff member
    // keeps an owner claim until they sign in again — and a forged one is not a wild scenario for a
    // token the client holds.
    const { db, shop, promo } = await context();
    await signInAs("captain", { claims: { roles: ["owner", "manager"] } });

    const to = await redirectedTo(() =>
      setPromoEnabledAction(withPromo(promo.id, { enable: "false" })),
    );

    expect(to).toBe(`/shop/${shop.slug}/promos?notice=not-authorized`);
    expect((await promoById(db, promo.id))?.status).toBe(promo.status);
  });
});
