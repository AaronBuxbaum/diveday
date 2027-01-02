import { describe, expect, it } from "vitest";
import { sitePeriod, sourceRows, type VisitorDay, visitorTotals } from "./site-totals";

const visitor = (over: Partial<VisitorDay> = {}): VisitorDay => ({
  day: "2027-01-02",
  source: "google.com",
  campaign: null,
  demo: false,
  contact: false,
  setup: false,
  ...over,
});

describe("sitePeriod", () => {
  it("covers whole UTC days ending today, beside an equally long stretch before", () => {
    const period = sitePeriod("7", new Date("2027-01-02T18:00:00Z"));
    expect(period.days).toHaveLength(7);
    expect([period.days[0], period.days.at(-1)]).toEqual(["2026-12-27", "2027-01-02"]);
    expect(period.before).toEqual(new Date("2026-12-20T00:00:00Z"));
    expect(period.from).toEqual(new Date("2026-12-27T00:00:00Z"));
    expect(period.to).toEqual(new Date("2027-01-03T00:00:00Z"));
  });

  it.each([undefined, "9999", ["7", "28"]])("reads %j as 28 days", (asked) => {
    expect(sitePeriod(asked, new Date("2027-01-02T18:00:00Z")).length).toBe("28");
  });
});

it("counts each visitor once per step", () => {
  expect(visitorTotals([visitor({ demo: true, setup: true }), visitor({ contact: true })])).toEqual(
    {
      visitors: 2,
      demo: 1,
      contact: 1,
      setup: 1,
    },
  );
});

it("splits a source by campaign, busiest first, and calls an unknown arrival direct", () => {
  const rows = sourceRows([
    visitor({ source: null }),
    visitor({ source: "email", campaign: "december", demo: true }),
    visitor({ source: "email", campaign: "december" }),
    visitor({ source: "email", campaign: "january" }),
  ]);
  expect(
    rows.map(({ source, campaign, visitors, demo }) => [source, campaign, visitors, demo]),
  ).toEqual([
    ["email", "december", 2, 1],
    ["direct", null, 1, 0],
    ["email", "january", 1, 0],
  ]);
});
