import { describe, expect, it } from "vitest";
import { grantTripCredit, redeemTripCredit } from "@/features/money/trip-credit/store";
import { fileScopedShopContext } from "@/test/db";
import { tripCreditTestFixture } from "@/test/trip-credit-fixture";
import { currentTripCreditCoverage, tripCreditBalance } from "./trip-credit-ledger";

const ctx = fileScopedShopContext();

describe("tripCreditBalance", () => {
  it("is zero with no entries, then what was granted less what was redeemed", async () => {
    const { db, shop, diver, grant, redeem } = await tripCreditTestFixture(ctx.db, ctx.shop);
    const balance = () => tripCreditBalance(db, shop.id, diver.id, "usd");
    expect(await balance()).toBe(0);
    expect((await grantTripCredit(db, grant)).ok).toBe(true);
    expect(await balance()).toBe(grant.amountCents);
    expect((await redeemTripCredit(db, redeem)).ok).toBe(true);
    expect(await balance()).toBe(0);
  });
});

describe("currentTripCreditCoverage", () => {
  it("is nothing on an unpaid seat, then the credit that paid for it", async () => {
    const { db, shop, booking, grant, redeem } = await tripCreditTestFixture(ctx.db, ctx.shop);
    const coverage = () => currentTripCreditCoverage(db, shop.id, booking.id);
    expect((await grantTripCredit(db, grant)).ok).toBe(true);
    expect(await coverage()).toBeNull();
    expect((await redeemTripCredit(db, redeem)).ok).toBe(true);
    expect(await coverage()).toMatchObject({ id: redeem.attemptId, kind: "redeem" });
  });
});
