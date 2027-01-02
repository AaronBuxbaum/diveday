import { and, count, countDistinct, desc, eq, gte, isNotNull, lt, max, sql } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { asBoolean, asCalendarDate, asDecimal, asInteger, asText } from "@/db/platform/sql-values";
import { pageSpeeds, shops, siteVisits } from "@/db/schema";
import { realShop } from "@/features/reports/founder-metrics";
import {
  type SitePeriod,
  type SiteTotals,
  sourceRows,
  type VisitorDay,
  visitorTotals,
} from "@/features/reports/site-totals";
import type { SiteArea } from "@/lib/reports/site-visits";
import type { CalendarDate } from "@/lib/time/calendar-date";

const LIST_LENGTH = 12;

type Range = { from: Date; to: Date };

function within({ from, to }: Range) {
  return and(gte(siteVisits.visitedAt, from), lt(siteVisits.visitedAt, to));
}

/** Each browser's day on DiveDay's own pages: how it arrived and what it went on to do. */
export async function visitorDays(db: DbExecutor, range: Range): Promise<VisitorDay[]> {
  const did = (kind: string) => sql`bool_or(${siteVisits.kind} = ${kind})`.mapWith(asBoolean);
  const first = (column: typeof siteVisits.source | typeof siteVisits.campaign) =>
    sql`(array_agg(${column} order by ${siteVisits.visitedAt}) filter (where ${siteVisits.source} is not null))[1]`
      .mapWith(asText)
      .nullable();
  return db
    .select({
      day: sql`to_char(min(${siteVisits.visitedAt}) at time zone 'UTC', 'YYYY-MM-DD')`.mapWith(
        asCalendarDate,
      ),
      source: first(siteVisits.source),
      campaign: first(siteVisits.campaign),
      demo: did("demo"),
      contact: sql`bool_or(${siteVisits.kind} in ('call', 'email'))`.mapWith(asBoolean),
      setup: did("setup"),
    })
    .from(siteVisits)
    .where(and(within(range), eq(siteVisits.area, "marketing")))
    .groupBy(siteVisits.visitor);
}

async function busiestPages(db: DbExecutor, range: Range, area: SiteArea) {
  const visitors = countDistinct(siteVisits.visitor);
  const views = count();
  return db
    .select({ page: siteVisits.page, visitors, views })
    .from(siteVisits)
    .where(and(within(range), eq(siteVisits.area, area), eq(siteVisits.kind, "view")))
    .groupBy(siteVisits.page)
    .orderBy(desc(visitors), desc(views), siteVisits.page)
    .limit(LIST_LENGTH);
}

async function shopUse(db: DbExecutor, range: Range) {
  const inArea = (area: SiteArea) => sql`filter (where ${siteVisits.area} = ${area})`;
  return db
    .select({
      slug: shops.slug,
      name: shops.name,
      staffDays:
        sql`count(distinct (${siteVisits.visitedAt} at time zone 'UTC')::date) ${inArea("staff")}`.mapWith(
          asInteger,
        ),
      divers: sql`count(distinct ${siteVisits.visitor}) ${inArea("diver")}`.mapWith(asInteger),
      bookings: sql`count(${siteVisits.id}) filter (where ${siteVisits.kind} = 'booking')`.mapWith(
        asInteger,
      ),
      lastStaffAt: max(
        sql`case when ${siteVisits.area} = 'staff' then ${siteVisits.visitedAt} end`,
      ).mapWith(siteVisits.visitedAt),
    })
    .from(shops)
    .leftJoin(siteVisits, and(eq(siteVisits.shopSlug, shops.slug), within(range)))
    .where(realShop())
    .groupBy(shops.id, shops.slug, shops.name)
    .orderBy(shops.name);
}

async function places(db: DbExecutor, range: Range) {
  const visitors = countDistinct(siteVisits.visitor);
  return db
    .select({ timeZone: sql`${siteVisits.timeZone}`.mapWith(asText), visitors })
    .from(siteVisits)
    .where(and(within(range), eq(siteVisits.area, "marketing"), isNotNull(siteVisits.timeZone)))
    .groupBy(siteVisits.timeZone)
    .orderBy(desc(visitors), siteVisits.timeZone)
    .limit(LIST_LENGTH);
}

async function devices(db: DbExecutor, range: Range) {
  return db
    .select({ device: siteVisits.device, visitors: countDistinct(siteVisits.visitor) })
    .from(siteVisits)
    .where(and(within(range), eq(siteVisits.area, "marketing")))
    .groupBy(siteVisits.device);
}

/** The three figures Google grades, each as what three visits in four were at least as good as. */
async function speeds(db: DbExecutor, range: Range) {
  const threeInFour = (
    column: typeof pageSpeeds.lcpMs | typeof pageSpeeds.inpMs | typeof pageSpeeds.cls,
  ) => sql`percentile_cont(0.75) within group (order by ${column})`.mapWith(asDecimal).nullable();
  const visits = count();
  return db
    .select({
      page: pageSpeeds.page,
      visits,
      lcp: threeInFour(pageSpeeds.lcpMs),
      inp: threeInFour(pageSpeeds.inpMs),
      cls: threeInFour(pageSpeeds.cls),
    })
    .from(pageSpeeds)
    .where(and(gte(pageSpeeds.measuredAt, range.from), lt(pageSpeeds.measuredAt, range.to)))
    .groupBy(pageSpeeds.page)
    .orderBy(desc(visits), pageSpeeds.page)
    .limit(LIST_LENGTH);
}

export type SiteReport = {
  period: SitePeriod;
  totals: SiteTotals;
  before: SiteTotals;
  days: { day: CalendarDate; visitors: number }[];
  sources: ReturnType<typeof sourceRows>;
  pages: Awaited<ReturnType<typeof busiestPages>>;
  screens: Awaited<ReturnType<typeof busiestPages>>;
  shops: Awaited<ReturnType<typeof shopUse>>;
  places: Awaited<ReturnType<typeof places>>;
  devices: Awaited<ReturnType<typeof devices>>;
  speeds: Awaited<ReturnType<typeof speeds>>;
};

export async function readSiteReport(db: DbExecutor, period: SitePeriod): Promise<SiteReport> {
  const range = { from: period.from, to: period.to };
  const [now, before, pages, screens, shopRows, placeRows, deviceRows, speedRows] = await queryAll(
    db,
    [
      () => visitorDays(db, range),
      () => visitorDays(db, { from: period.before, to: period.from }),
      () => busiestPages(db, range, "marketing"),
      () => busiestPages(db, range, "staff"),
      () => shopUse(db, range),
      () => places(db, range),
      () => devices(db, range),
      () => speeds(db, range),
    ],
  );
  return {
    period,
    totals: visitorTotals(now),
    before: visitorTotals(before),
    days: period.days.map((day) => ({
      day,
      visitors: now.filter((visitor) => visitor.day === day).length,
    })),
    sources: sourceRows(now).slice(0, LIST_LENGTH),
    pages,
    screens,
    shops: shopRows,
    places: placeRows,
    devices: deviceRows,
    speeds: speedRows,
  };
}
