import { describe, expect, it, vi } from "vitest";
import { promotionProviderFromEnvironment } from "@/db/money/stripe-providers";
import { record } from "@/test/narrow";
import { stripeResponse } from "@/test/substrate-fixtures/lib/payments/__fixtures__/stripe-response";

/** The `stripe_api.request_threw` lines a case wrote, parsed. */
function threwLines(spy: { mock: { calls: unknown[][] } }): Array<Record<string, unknown>> {
  return spy.mock.calls
    .map((call) => record(JSON.parse(String(call[0]))))
    .filter((line) => line.event === "stripe_api.request_threw");
}

function providerWith(env: Record<string, string | undefined>, fetchImpl: typeof fetch) {
  return promotionProviderFromEnvironment(env, fetchImpl);
}

const request = {
  stripeAccountId: "acct_123",
  code: "SAVE50-A1B2C3",
  discount: { kind: "percent", percent: 50 } as const,
  currency: "usd",
  expiresAt: new Date("2026-07-29T12:00:00Z"),
  maxRedemptions: 4,
  idempotencyKey: "promo-1",
};

function ok(json: unknown) {
  return stripeResponse(json);
}

describe("stripe promotion provider", () => {
  it("is not_configured without a Stripe key", async () => {
    const provider = providerWith({}, vi.fn());
    expect(await provider.createTripPromotion(request)).toEqual({ status: "not_configured" });
  });

  it("creates a coupon then a promotion code on the connected account", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "coupon_1" }))
      .mockResolvedValueOnce(ok({ id: "promo_1" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    const result = await provider.createTripPromotion(request);
    expect(result).toEqual({
      status: "created",
      stripeCouponId: "coupon_1",
      stripePromotionCodeId: "promo_1",
    });

    expect(fetchImpl.mock.calls[0][0]).toBe("https://api.stripe.com/v1/coupons");
    const couponCall = fetchImpl.mock.calls[0][1];
    expect(couponCall.headers).toMatchObject({
      Authorization: "Bearer sk_test",
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Account": "acct_123",
    });
    expect(couponCall.headers["Idempotency-Key"]).toBe("promo-1:coupon");
    const couponForm = new URLSearchParams(couponCall.body);
    expect(couponForm.get("percent_off")).toBe("50");
    expect(couponForm.get("duration")).toBe("once");

    expect(fetchImpl.mock.calls[1][0]).toBe("https://api.stripe.com/v1/promotion_codes");
    const promoCall = fetchImpl.mock.calls[1][1];
    expect(promoCall.headers["Idempotency-Key"]).toBe("promo-1:promotion_code");
    const promoForm = new URLSearchParams(promoCall.body);
    expect(promoForm.get("coupon")).toBe("coupon_1");
    expect(promoForm.get("code")).toBe("SAVE50-A1B2C3");
    expect(promoForm.get("max_redemptions")).toBe("4");
    expect(promoForm.get("expires_at")).toBe(
      String(Math.floor(request.expiresAt.getTime() / 1000)),
    );
  });

  it("never redeems below once, even when the trip had zero open seats", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "coupon_1" }))
      .mockResolvedValueOnce(ok({ id: "promo_1" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    await provider.createTripPromotion({ ...request, maxRedemptions: 0 });
    const promoForm = new URLSearchParams(fetchImpl.mock.calls[1][1].body);
    expect(promoForm.get("max_redemptions")).toBe("1");
  });

  it("fails without creating a promotion code when the coupon call fails", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(stripeResponse({}, 400));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.createTripPromotion(request)).toEqual({ status: "failed" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("fails when the promotion-code call fails after the coupon is created", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "coupon_1" }))
      .mockResolvedValueOnce(stripeResponse({}, 400));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.createTripPromotion(request)).toEqual({ status: "failed" });
  });

  it("fails on a network error, and logs the throw", async () => {
    const warned = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network"));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.createTripPromotion(request)).toEqual({ status: "failed" });
    expect(threwLines(warned)).toEqual([
      expect.objectContaining({ operation: "create_promotion", errorCode: "Error" }),
    ]);
    warned.mockRestore();
  });
});

describe("createShopPromotion", () => {
  const shopRequest = {
    stripeAccountId: "acct_123",
    code: "REEF20",
    discount: { kind: "percent", percent: 20 } as const,
    currency: "usd",
    name: "Returning divers",
    expiresAt: null,
    maxRedemptions: null,
    idempotencyKey: "shop-promo-1",
  };

  it("is not_configured without a Stripe key", async () => {
    const provider = providerWith({}, vi.fn());
    expect(await provider.createShopPromotion(shopRequest)).toEqual({ status: "not_configured" });
  });

  it("leaves both bounds unset when the shop set none, rather than inventing one", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "coupon_2" }))
      .mockResolvedValueOnce(ok({ id: "promo_2" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.createShopPromotion(shopRequest)).toEqual({
      status: "created",
      stripeCouponId: "coupon_2",
      stripePromotionCodeId: "promo_2",
    });

    const couponForm = new URLSearchParams(fetchImpl.mock.calls[0][1].body);
    expect(couponForm.get("name")).toBe("Returning divers");
    const promoForm = new URLSearchParams(fetchImpl.mock.calls[1][1].body);
    expect(promoForm.get("code")).toBe("REEF20");
    expect(promoForm.has("max_redemptions")).toBe(false);
    expect(promoForm.has("expires_at")).toBe(false);
  });

  it("shortens a long staff label to the 40 characters Stripe takes for a coupon name", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "coupon_3" }))
      .mockResolvedValueOnce(ok({ id: "promo_3" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    await provider.createShopPromotion({
      ...shopRequest,
      name: "Returning divers get this every single season they dive with us".repeat(2),
    });
    const couponForm = new URLSearchParams(fetchImpl.mock.calls[0][1].body);
    expect(couponForm.get("name")?.length).toBe(40);
  });

  it("passes the bounds through when the shop did set them", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "coupon_2" }))
      .mockResolvedValueOnce(ok({ id: "promo_2" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    const expiresAt = new Date("2026-09-01T00:00:00Z");
    await provider.createShopPromotion({ ...shopRequest, expiresAt, maxRedemptions: 25 });

    const promoForm = new URLSearchParams(fetchImpl.mock.calls[1][1].body);
    expect(promoForm.get("max_redemptions")).toBe("25");
    expect(promoForm.get("expires_at")).toBe(String(Math.floor(expiresAt.getTime() / 1000)));
  });

  it("fails on a network error rather than reporting a code that was never minted", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network"));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    expect(await provider.createShopPromotion(shopRequest)).toEqual({ status: "failed" });
  });

  it("mints a fixed-amount code as amount_off in the shop's currency, never a percent", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "coupon_3" }))
      .mockResolvedValueOnce(ok({ id: "promo_3" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    await provider.createShopPromotion({
      ...shopRequest,
      discount: { kind: "amount", amountCents: 2000 },
      currency: "eur",
    });

    const couponForm = new URLSearchParams(fetchImpl.mock.calls[0][1].body);
    expect(couponForm.get("amount_off")).toBe("2000");
    expect(couponForm.get("currency")).toBe("eur");
    expect(couponForm.has("percent_off")).toBe(false);
  });

  it("mints an IDR amount_off in Stripe's hundredths, so Rp 100,000 off is not Rp 1,000", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(ok({ id: "coupon_4" }))
      .mockResolvedValueOnce(ok({ id: "promo_4" }));
    const provider = providerWith({ STRIPE_SECRET_KEY: "sk_test" }, fetchImpl);
    await provider.createShopPromotion({
      ...shopRequest,
      discount: { kind: "amount", amountCents: 100_000 },
      currency: "idr",
    });
    const couponForm = new URLSearchParams(fetchImpl.mock.calls[0][1].body);
    expect(couponForm.get("amount_off")).toBe("10000000");
  });
});
