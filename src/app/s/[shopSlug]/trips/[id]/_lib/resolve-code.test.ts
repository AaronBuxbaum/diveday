import { describe, expect, it, vi } from "vitest";
import { checkoutPromo, resolveCode } from "./resolve-code";

const promo = (id: string) => ({
  id,
  code: id.toUpperCase(),
  discountPercent: 10,
  discountAmountCents: null,
  stripePromotionCodeId: `promo_${id}`,
});

describe("resolveCode", () => {
  it("looks nothing up when no code was typed", async () => {
    const find = { tripPromo: vi.fn(), shopPromo: vi.fn() };
    expect(await resolveCode("", find)).toEqual({ ok: true, tripPromo: null, shopPromo: null });
    expect(find.tripPromo).not.toHaveBeenCalled();
    expect(find.shopPromo).not.toHaveBeenCalled();
  });

  it("prefers the trip's own deal and never asks the shop", async () => {
    const find = { tripPromo: vi.fn(async () => promo("trip")), shopPromo: vi.fn() };
    expect(await resolveCode("TRIP", find)).toEqual({
      ok: true,
      tripPromo: promo("trip"),
      shopPromo: null,
    });
    expect(find.tripPromo).toHaveBeenCalledWith("TRIP");
    expect(find.shopPromo).not.toHaveBeenCalled();
  });

  it("falls back to a shop-wide code", async () => {
    const find = {
      tripPromo: vi.fn(async () => null),
      shopPromo: vi.fn(async () => promo("shop")),
    };
    expect(await resolveCode("SHOP", find)).toEqual({
      ok: true,
      tripPromo: null,
      shopPromo: promo("shop"),
    });
    expect(find.shopPromo).toHaveBeenCalledWith("SHOP");
  });

  it("refuses a code neither kind knows", async () => {
    const find = { tripPromo: vi.fn(async () => null), shopPromo: vi.fn(async () => null) };
    expect(await resolveCode("NOPE", find)).toEqual({ ok: false });
  });
});

describe("checkoutPromo", () => {
  it("hands Stripe the one matched code and snapshots its discount", () => {
    expect(checkoutPromo({ tripPromo: null, shopPromo: promo("shop") })).toEqual({
      promotionCode: "promo_shop",
      tripPromo: undefined,
      shopPromo: { id: "shop", code: "SHOP", discountPercent: 10, discountAmountCents: null },
    });
    expect(checkoutPromo({ tripPromo: promo("trip"), shopPromo: null })).toEqual({
      promotionCode: "promo_trip",
      tripPromo: { id: "trip", code: "TRIP", discountPercent: 10, discountAmountCents: null },
      shopPromo: undefined,
    });
  });

  it("passes no code when none matched or the match has no Stripe twin", () => {
    expect(checkoutPromo({ tripPromo: null, shopPromo: null })).toEqual({
      promotionCode: undefined,
      tripPromo: undefined,
      shopPromo: undefined,
    });
    const unsynced = { ...promo("trip"), stripePromotionCodeId: null };
    expect(checkoutPromo({ tripPromo: unsynced, shopPromo: null }).promotionCode).toBeUndefined();
  });
});
