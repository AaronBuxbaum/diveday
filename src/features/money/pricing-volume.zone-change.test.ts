import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { collectionEntries, shops } from "@/db/schema";
import { unseededTestDb } from "@/test/db";
import { closePricingMonth, processedVolumeCents } from "./pricing-volume";

const TERMS = { plan: "percent_of_volume", monthlyCents: 0, basisPoints: 300 } as const;
const JUNE = { year: 2031, month: 6 };
const JULY = { year: 2031, month: 7 };
const AUGUST = { year: 2031, month: 8 };
afterEach(() => vi.unstubAllEnvs());

async function fixture() {
  const db = await unseededTestDb();
  const [shop] = await db
    .insert(shops)
    .values({ name: "Moved Zone", slug: "moved-zone", timezone: "UTC" })
    .returning();
  if (!shop) throw new Error("shop missing");
  const collect = (amountCents: number, at: string) =>
    db.insert(collectionEntries).values({
      shopId: shop.id,
      sourceType: "booking",
      sourceId: randomUUID(),
      currency: "usd",
      method: "cash",
      amountCents,
      evidence: {},
      recordedAt: new Date(at),
    });
  const close = (
    month: typeof JUNE,
    timeZone: string,
    freeUntil: Date | null = null,
    clock = "2031-10-02T12:00:00Z",
  ) => {
    vi.stubEnv("DIVEDAY_CLOCK", clock);
    return closePricingMonth(db, {
      shopId: shop.id,
      month,
      timeZone,
      terms: TERMS,
      freeUntil,
      currency: "usd",
    });
  };
  const running = (month: typeof JUNE, timeZone: string) =>
    processedVolumeCents(db, {
      shopId: shop.id,
      month,
      timeZone,
      freeUntil: null,
      endedAt: null,
      currency: "usd",
    });
  return { collect, close, running };
}

describe("a shop time-zone change between two closes", () => {
  it("bills a collection in two overlapping months exactly once", async () => {
    const f = await fixture();
    await f.collect(10_000, "2031-06-30T22:00:00Z");
    expect(await f.close(JUNE, "UTC")).toMatchObject({ volumeCents: 10_000 });
    expect(await f.running(JULY, "Pacific/Auckland")).toBe(0);
    expect(await f.close(JULY, "Pacific/Auckland")).toMatchObject({
      volumeCents: 0,
      coversFrom: new Date("2031-07-01T00:00:00Z"),
      coversTo: new Date("2031-07-31T12:00:00Z"),
    });
  });

  it("bills a collection that falls between two months exactly once", async () => {
    const f = await fixture();
    await f.collect(10_000, "2031-07-01T02:00:00Z");
    expect(await f.close(JUNE, "UTC")).toMatchObject({ volumeCents: 0 });
    expect(await f.running(JULY, "America/New_York")).toBe(10_000);
    expect(await f.close(JULY, "America/New_York")).toMatchObject({ volumeCents: 10_000 });
    expect(await f.close(AUGUST, "America/New_York")).toMatchObject({ volumeCents: 0 });
  });

  it("closes later months when the first month's collection moves into a month never closed", async () => {
    const f = await fixture();
    await f.collect(10_000, "2031-07-01T02:00:00Z");
    expect(await f.close(JULY, "UTC")).toMatchObject({ volumeCents: 10_000 });
    expect(await f.close(AUGUST, "America/New_York")).toMatchObject({ volumeCents: 0 });
  });

  it("keeps free-term money free when it falls between two months", async () => {
    const f = await fixture();
    await f.collect(10_000, "2031-07-01T02:00:00Z");
    const freeUntil = new Date("2031-07-01T03:00:00Z");
    await f.close(JUNE, "UTC", freeUntil);
    expect(await f.close(JULY, "America/New_York", freeUntil)).toMatchObject({ volumeCents: 0 });
  });

  it("still refuses to leap over a whole month with an unbilled collection", async () => {
    const f = await fixture();
    await f.collect(10_000, "2031-07-15T12:00:00Z");
    await f.close(JUNE, "UTC");
    await expect(f.close(AUGUST, "America/New_York")).rejects.toThrow(
      "pricing_close_missing_earlier_month",
    );
  });

  it("counts a collection at the first instant of a closed month as covered", async () => {
    const f = await fixture();
    await f.collect(10_000, "2031-06-01T00:00:00Z");
    expect(await f.close(JUNE, "UTC")).toMatchObject({ volumeCents: 10_000 });
    expect(await f.close(JULY, "UTC")).toMatchObject({ volumeCents: 0 });
  });

  it("leaves a collection at the instant a closed month ended to the next month", async () => {
    const f = await fixture();
    await f.collect(10_000, "2031-07-01T00:00:00Z");
    expect(await f.close(JUNE, "UTC")).toMatchObject({ volumeCents: 0 });
    await expect(f.close(AUGUST, "UTC")).rejects.toThrow("pricing_close_missing_earlier_month");
  });

  it("closes at the instant the covered month ends, and not a second sooner", async () => {
    const f = await fixture();
    await expect(f.close(JUNE, "UTC", null, "2031-06-30T23:59:59Z")).rejects.toThrow(
      "pricing_close_month_not_finished",
    );
    expect(await f.close(JUNE, "UTC", null, "2031-07-01T00:00:00Z")).toMatchObject({
      volumeCents: 0,
    });
  });
});
