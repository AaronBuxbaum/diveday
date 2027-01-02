import { pageSpeeds, siteVisits } from "@/db/schema";
import { DAY_MS } from "@/lib/time/clock";
import type { FactContext } from "./index";

const ARRIVALS = [
  { source: "google.com", campaign: null, page: "/", timeZone: "America/New_York", count: 23 },
  { source: "email", campaign: "december", page: "/hello", timeZone: "America/Cancun", count: 11 },
  { source: "direct", campaign: null, page: "/pricing", timeZone: "America/Chicago", count: 8 },
  {
    source: "scubaboard.com",
    campaign: null,
    page: "/product",
    timeZone: "Europe/Madrid",
    count: 5,
  },
] as const;
const PERIOD_DAYS = 28;

/** Four weeks of visitors from four places, some of whom went on to the demo and the set-up form. */
export async function countAMonthOfVisitors({ db, shop, now }: FactContext): Promise<void> {
  const at = (days: number) => new Date(now.getTime() - days * DAY_MS);
  const visits = ARRIVALS.flatMap(({ count, page, source, campaign, timeZone }) =>
    Array.from({ length: count }, (_, index) => ({
      kind: "view" as const,
      area: "marketing" as const,
      page,
      source,
      campaign,
      timeZone,
      visitor: `${source}-${index}`,
      device: index % 3 === 0 ? ("computer" as const) : ("phone" as const),
      visitedAt: at((index * index + count) % PERIOD_DAYS),
    })),
  );
  const outcomes = visits.flatMap((visit, index) => {
    const kinds = [
      ...(index % 4 === 0 ? (["demo"] as const) : []),
      ...(index % 9 === 0 ? (["call"] as const) : []),
      ...(index % 16 === 0 ? (["setup"] as const) : []),
    ];
    return kinds.map((kind) => ({ ...visit, kind, page: "/", source: null, campaign: null }));
  });
  const staff = [0, 1, 2, 5].map((days) => ({
    kind: "view" as const,
    area: "staff" as const,
    page: days === 5 ? "/shop/[shop]/trips/[id]" : "/shop/[shop]",
    shopSlug: shop.slug,
    visitor: `staff-${days}`,
    device: "phone" as const,
    visitedAt: at(days),
  }));
  await db.delete(siteVisits);
  await db.delete(pageSpeeds);
  await db.insert(siteVisits).values([...visits, ...outcomes, ...staff]);
  await db.insert(pageSpeeds).values([
    { page: "/", device: "phone", lcpMs: 1_400, inpMs: 90, cls: 0.01, measuredAt: at(1) },
    { page: "/shop/[shop]", device: "phone", lcpMs: 2_900, inpMs: 240, cls: 0, measuredAt: at(1) },
    { page: "/pricing", device: "phone", lcpMs: 4_600, inpMs: null, cls: 0.3, measuredAt: at(1) },
  ]);
}
