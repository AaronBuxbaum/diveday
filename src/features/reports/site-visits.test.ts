import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db/client";
import { pageSpeeds, shops, siteVisits } from "@/db/schema";
import { QUIET_DEMO_COOKIE, quietDemoToken } from "@/features/demo/quiet-demo-device";
import { sitePeriod } from "@/features/reports/site-totals";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { requestWith } from "@/test/harness";
import { readSiteReport } from "./site-report";
import {
  recordPageSpeed,
  recordSiteOutcome,
  recordSiteVisit,
  siteVisitBeaconSchema,
  visitorCode,
} from "./site-visits";

const ctx = fileScopedShopContext();
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Mobile Safari";

function browse(over: { ip?: string; userAgent?: string; cookies?: Record<string, string> } = {}) {
  requestWith({
    headers: {
      host: "www.dive.day",
      "x-forwarded-for": over.ip ?? "203.0.113.7",
      "user-agent": over.userAgent ?? PHONE,
    },
    cookies: over.cookies,
  });
}

const stored = () => ctx.db.select().from(siteVisits);

beforeEach(() => {
  vi.mocked(getDb).mockResolvedValue(ctx.db);
  browse();
});

describe("recording a visit", () => {
  it("keeps the page, the source and a code, and no address", async () => {
    await recordSiteVisit({
      kind: "view",
      path: "/pricing",
      arrival: { referrerHost: "www.google.com" },
      timeZone: "America/Cancun",
    });
    const [row] = await stored();
    expect(row).toMatchObject({
      area: "marketing",
      page: "/pricing",
      source: "google.com",
      device: "phone",
      timeZone: "America/Cancun",
    });
    expect(JSON.stringify(row)).not.toContain("203.0.113.7");
  });

  it("files a demo shop's pages apart from a real shop's", async () => {
    const path = `/shop/${ctx.shop.slug}`;
    await recordSiteVisit({ kind: "view", path });
    await ctx.db.update(shops).set({ isDemo: false }).where(eq(shops.id, ctx.shop.id));
    await recordSiteVisit({ kind: "view", path });
    expect((await stored()).map(({ area }) => area).sort()).toEqual(["demo", "staff"]);
  });

  it.each([
    ["a robot", () => browse({ userAgent: "Googlebot/2.1" })],
    ["no browser at all", () => browse({ userAgent: "" })],
    [
      "the founder's own browser",
      () => browse({ cookies: { [QUIET_DEMO_COOKIE]: quietDemoToken() ?? "" } }),
    ],
  ])("counts nothing for %s", async (_name, arrange) => {
    arrange();
    await recordSiteVisit({ kind: "view", path: "/" });
    await recordSiteOutcome("demo", "/");
    expect(await stored()).toEqual([]);
  });

  it("counts nothing for a shop that does not exist", async () => {
    await recordSiteVisit({ kind: "view", path: "/s/no-such-shop" });
    expect(await stored()).toEqual([]);
  });

  it("lets the visitor carry on when the count cannot be written", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getDb).mockRejectedValue(new Error("down"));
    await expect(recordSiteVisit({ kind: "view", path: "/" })).resolves.toBeUndefined();
  });
});

it("gives one browser one code a day, and a new one tomorrow", () => {
  const today = new Date("2027-01-02T01:00:00Z");
  const code = visitorCode("203.0.113.7", PHONE, today);
  expect(visitorCode("203.0.113.7", PHONE, new Date("2027-01-02T23:00:00Z"))).toBe(code);
  expect(visitorCode("203.0.113.7", PHONE, new Date("2027-01-03T00:00:00Z"))).not.toBe(code);
  expect(visitorCode("203.0.113.8", PHONE, today)).not.toBe(code);
});

it("accepts only the browser's own kinds, and drops a time zone that is not one", () => {
  expect(siteVisitBeaconSchema.safeParse({ kind: "booking", path: "/" }).success).toBe(false);
  expect(
    siteVisitBeaconSchema.parse({ kind: "view", path: "/", timeZone: "<b>" }).timeZone,
  ).toBeNull();
});

describe("the report", () => {
  const read = () => readSiteReport(ctx.db, sitePeriod("7", nowDate()));

  it("credits the demo and the set-up request to where the visitor first came from", async () => {
    await recordSiteVisit({
      kind: "view",
      path: "/hello",
      arrival: { utmSource: "email", utmCampaign: "december" },
    });
    await recordSiteVisit({ kind: "view", path: "/pricing" });
    await recordSiteOutcome("demo", "/");
    await recordSiteOutcome("setup", "/get-set-up");
    browse({ ip: "203.0.113.9" });
    await recordSiteVisit({ kind: "view", path: "/pricing", arrival: {} });

    const report = await read();
    expect(report.totals).toEqual({ visitors: 2, demo: 1, contact: 0, setup: 1 });
    expect(report.before.visitors).toBe(0);
    expect(report.sources).toEqual([
      { source: "direct", campaign: null, visitors: 1, demo: 0, contact: 0, setup: 0 },
      { source: "email", campaign: "december", visitors: 1, demo: 1, contact: 0, setup: 1 },
    ]);
    expect(report.pages[0]).toEqual({ page: "/pricing", visitors: 2, views: 2 });
    expect(report.days.at(-1)?.visitors).toBe(2);
    expect(report.devices).toEqual([{ device: "phone", visitors: 2 }]);
  });

  it("lists every real shop, used or not, and no demo shop", async () => {
    expect((await read()).shops).toEqual([]);
    await ctx.db.update(shops).set({ isDemo: false }).where(eq(shops.id, ctx.shop.id));
    expect((await read()).shops).toEqual([
      expect.objectContaining({ slug: ctx.shop.slug, staffDays: 0, divers: 0, lastStaffAt: null }),
    ]);
    await recordSiteVisit({ kind: "view", path: `/shop/${ctx.shop.slug}` });
    browse({ ip: "203.0.113.9" });
    await recordSiteVisit({ kind: "view", path: `/s/${ctx.shop.slug}` });
    await recordSiteOutcome("booking", `/s/${ctx.shop.slug}`);
    expect((await read()).shops).toEqual([
      expect.objectContaining({
        staffDays: 1,
        divers: 1,
        bookings: 1,
        lastStaffAt: expect.any(Date),
      }),
    ]);
  });

  it("gives each page the speed three visits in four beat", async () => {
    for (const value of [1_000, 2_000, 3_000, 4_000, 5_000]) {
      await recordPageSpeed({ url: "/", metrics: [{ name: "LCP", value }] }, "/");
    }
    expect(await ctx.db.select().from(pageSpeeds)).toHaveLength(5);
    expect((await read()).speeds).toEqual([
      { page: "/", visits: 5, lcp: 4_000, inp: null, cls: null },
    ]);
  });
});
