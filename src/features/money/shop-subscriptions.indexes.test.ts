import { describe, expect, it } from "vitest";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { applyBillingEffect, ensureShopBillingCustomer } from "./shop-subscriptions";

const CUSTOMER = "shop_subscriptions_stripe_customer_unique";
const SUBSCRIPTION = "shop_subscriptions_stripe_subscription_unique";

describe("shop subscriptions and the two Stripe id indexes", () => {
  it("answers null for a held customer id, and throws the other index", async () => {
    const { db, shop } = await seededShopContext();
    const ensure = () => ensureShopBillingCustomer(db, shop.id, "cus_a");
    await expect(
      whileViolating(db, "shop_subscriptions", SUBSCRIPTION, ensure),
    ).rejects.toMatchObject(thrownViolation(SUBSCRIPTION));
    expect(await whileViolating(db, "shop_subscriptions", CUSTOMER, ensure)).toBeNull();
  });

  it("answers claimed elsewhere for a held subscription id, and throws the other index", async () => {
    const { db, shop } = await seededShopContext();
    await ensureShopBillingCustomer(db, shop.id, "cus_a");
    const complete = () =>
      applyBillingEffect(db, {
        kind: "checkout_completed",
        sessionId: "cs_a",
        customerId: "cus_a",
        subscriptionId: "sub_a",
        shopIdClaim: shop.id,
        currency: "usd",
      });
    await expect(
      whileViolating(db, "shop_subscriptions", CUSTOMER, complete),
    ).rejects.toMatchObject(thrownViolation(CUSTOMER));
    expect(await whileViolating(db, "shop_subscriptions", SUBSCRIPTION, complete)).toBe(
      "subscription_claimed_elsewhere",
    );
  });
});
