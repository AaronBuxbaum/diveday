import { afterEach, describe, expect, it, vi } from "vitest";
import { shops } from "@/db/schema";
import { unseededTestDb } from "@/test/db";
import { closePricingMonth, meterIdentifier } from "./pricing-volume";

const JUNE = { year: 2031, month: 6 };
const TERMS = { plan: "percent_of_volume", monthlyCents: 0, basisPoints: 300 } as const;
afterEach(() => vi.unstubAllEnvs());

describe("the billing meter name", () => {
  it("names the shop, the month and the currency, so two currencies never share a meter", () => {
    expect(meterIdentifier("shop-1", JUNE, "jpy")).toBe("diveday-fee-shop-1-2031-06-jpy");
    expect(meterIdentifier("shop-1", JUNE, "eur")).not.toBe(meterIdentifier("shop-1", JUNE, "usd"));
  });

  it("carries the shop's own currency on a closed statement", async () => {
    const db = await unseededTestDb();
    const [shop] = await db
      .insert(shops)
      .values({ name: "Yen Shop", slug: "yen-shop", timezone: "Asia/Tokyo", currency: "jpy" })
      .returning();
    if (!shop) throw new Error("shop missing");
    vi.stubEnv("DIVEDAY_CLOCK", "2031-10-02T12:00:00Z");

    const statement = await closePricingMonth(db, {
      shopId: shop.id,
      month: JUNE,
      timeZone: shop.timezone,
      terms: TERMS,
      freeUntil: null,
    });

    expect(statement.currency).toBe("jpy");
    expect(statement.stripeMeterIdentifier).toBe(`diveday-fee-${shop.id}-2031-06-jpy`);
  });
});
