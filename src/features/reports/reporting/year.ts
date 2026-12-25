import {
  and,
  asc,
  count,
  countDistinct,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  min,
  ne,
  sql,
  sum,
} from "drizzle-orm";
import { levelCardLevel } from "@/db/certifications/card-columns";
import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { asInteger, asText, countWhere } from "@/db/platform/sql-values";
import {
  boats,
  bookings,
  cards,
  diveSites,
  importedPaymentHistory,
  includingDeleted,
  tripAssignments,
  tripDives,
  trips,
  tripsWithDeleted,
} from "@/db/schema/index";
import { noDepartureOrNotRehearsal, notRehearsal } from "@/db/trips/trips";
import type { ShopYearDay, ShopYearInput } from "@/features/reports/shop-year";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";
import type { MonthRef } from "@/lib/time/calendar";
import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { shopDaysBounds, shopMonthBounds, wallTimeToUtc } from "@/lib/time/zoned";
import { DEPARTURE_BUFFER_MS } from "@/lib/trips/departure-clock";
import type { MonthlyReportInput } from "./rules";
import { ACTIVE_BOOKING_STATUSES, getMonthlyReport } from "./store";

/**
 * The departure time of this shop's oldest reportable trip, or null when the
 * shop has never scheduled one. The reports page uses it as the floor of its
 * back arrow: a shop that opened in March should not be handed a control
 * offering to walk back to 1970, and it is the same bound the page clamps a
 * hand-typed `?month=` against. Cancelled trips are excluded for the reason
 * every other aggregate here excludes them — a cancelled boat sailed nothing,
 * so its month is not a month with data.
 */
export async function earliestReportedTripStart(
  db: DbExecutor,
  shopId: string,
): Promise<Date | null> {
  const [row] = await db
    .select({ startsAt: trips.startsAt })
    .from(trips)
    .where(and(eq(trips.shopId, shopId), ne(trips.status, "cancelled"), notRehearsal(trips)))
    .orderBy(asc(trips.startsAt), asc(trips.title), asc(trips.id))
    .limit(1);
  return row?.startsAt ?? null;
}

/**
 * The first source-financial day that can affect the report's aggregate. This
 * deliberately follows the same currency/direction/amount gate as
 * `getMonthlyReport`, so the back arrow never reaches backwards merely for
 * an ambiguous receipt that the report itself correctly leaves out.
 */
export async function earliestImportedFinancialHistoryDate(
  db: DbExecutor,
  shopId: string,
  currency = "usd",
): Promise<string | null> {
  const [row] = await db
    .select({ occurredOn: importedPaymentHistory.occurredOn })
    .from(importedPaymentHistory)
    .where(
      and(
        eq(importedPaymentHistory.shopId, shopId),
        eq(importedPaymentHistory.currency, currency),
        isNotNull(importedPaymentHistory.amountCents),
        inArray(importedPaymentHistory.direction, ["payment", "refund"]),
      ),
    )
    .orderBy(asc(importedPaymentHistory.occurredOn))
    .limit(1);
  return row?.occurredOn ?? null;
}

/**
 * **The year's money, month by month**: one
 * month report per month of the shop's year that has begun, each over the
 * departures that left before `now`, so the current month reads "so far" and
 * nothing on the books is counted. The year is the season: a
 * season that starts mid-month opens and closes on a part of that month. The
 * year CSV writes one row per entry; the year view sums them through
 * {@link getYearToDate} instead, one read.
 */
export async function getYearMonthInputs(
  db: DbExecutor,
  shopId: string,
  options: {
    timeZone: string;
    currency?: string;
    startsOn: CalendarDate;
    endsOn: CalendarDate;
    now: Date;
  },
): Promise<{ month: MonthRef; input: MonthlyReportInput }[]> {
  const { timeZone, now } = options;
  const window = shopDaysBounds(options.startsOn, options.endsOn, timeZone);
  const months: { month: MonthRef; from: Date; to: Date }[] = [];
  let month: MonthRef = {
    year: Number(options.startsOn.slice(0, 4)),
    month: Number(options.startsOn.slice(5, 7)),
  };
  for (;;) {
    const bounds = shopMonthBounds(month, timeZone);
    const from = bounds.from > window.from ? bounds.from : window.from;
    if (from >= window.to || from >= now) break;
    const to = [bounds.to, window.to, now].reduce((left, right) => (right < left ? right : left));
    months.push({ month, from, to });
    month =
      month.month === 12
        ? { year: month.year + 1, month: 1 }
        : { ...month, month: month.month + 1 };
  }
  return queryAll(
    db,
    months.map(({ month: reportMonth, from, to }) => async () => {
      const input = await getMonthlyReport(db, shopId, from, to, options);
      return { month: reportMonth, input };
    }),
  );
}

/**
 * The year so far as one month report: every departure of the shop's year
 * that left before `now`. Revenue, tax and tips add across departures, so
 * this is the sum of {@link getYearMonthInputs}' rows in one read.
 */
export async function getYearToDate(
  db: DbExecutor,
  shopId: string,
  options: {
    timeZone: string;
    currency?: string;
    startsOn: CalendarDate;
    endsOn: CalendarDate;
    now: Date;
  },
): Promise<MonthlyReportInput> {
  const { from, to } = shopDaysBounds(options.startsOn, options.endsOn, options.timeZone);
  return getMonthlyReport(db, shopId, from, to < options.now ? to : options.now, options);
}

type ShopYearWindow = { shopId: string; timeZone: string; from: Date; to: Date; sailedBy: Date };

function shopYearRows(db: DbExecutor, { shopId, timeZone, from, to, sailedBy }: ShopYearWindow) {
  const sailedInYear = and(
    eq(tripsWithDeleted.shopId, shopId),
    ne(tripsWithDeleted.status, "cancelled"),
    gte(tripsWithDeleted.startsAt, from),
    lt(tripsWithDeleted.startsAt, to),
    lte(tripsWithDeleted.startsAt, sailedBy),
  );

  // `::text` on the bound zone, not decoration: `AT TIME ZONE` has both a
  // `text` and an `interval` overload, and an untyped parameter leaves
  // Postgres to pick between them. Grouped **by ordinal** for the reason
  // `pagedOrdersByDay` writes down: drizzle binds a fresh placeholder on every
  // embed, so a re-emitted expression is `$3` where the select is `$1` and
  // Postgres refuses the query naming a column the GROUP BY plainly contains.
  const localDay =
    sql`to_char(${tripsWithDeleted.startsAt} at time zone ${timeZone}::text, 'YYYY-MM-DD')`.mapWith(
      asText,
    );

  const localMonth =
    sql`to_char(${tripsWithDeleted.startsAt} at time zone ${timeZone}::text, 'YYYY-MM')`.mapWith(
      asText,
    );
  // **Divers are people**: `countDistinct` on the person, as
  // `seasonScale` counts the home's season, so the year and the hundredth-diver
  // line agree. Seats aboard stay a count of bookings: they fill the strip.
  const seated = and(
    eq(bookings.tripId, tripsWithDeleted.id),
    eq(bookings.shopId, shopId),
    inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
  );
  return queryAll(db, [
    () =>
      db
        .select({ day: localDay, boats: count(), seats: sum(tripsWithDeleted.capacity) })
        .from(tripsWithDeleted)
        .where(
          and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
        )
        .groupBy(sql`1`),
    () =>
      db
        .select({
          day: localDay,
          divers: countDistinct(bookings.personId),
          aboard: count(bookings.id),
        })
        .from(tripsWithDeleted)
        .innerJoin(bookings, seated)
        .where(
          and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
        )
        .groupBy(sql`1`),
    () =>
      db
        .select({ month: localMonth, divers: countDistinct(bookings.personId) })
        .from(tripsWithDeleted)
        .innerJoin(bookings, seated)
        .where(
          and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
        )
        .groupBy(sql`1`),
    () =>
      db
        .select({ divers: countDistinct(bookings.personId) })
        .from(tripsWithDeleted)
        .innerJoin(bookings, seated)
        .where(
          and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
        ),
    // Days per hull, not departures per hull: a boat that goes out twice in a
    // day was at sea once. A departure with no boat on it contributes to the
    // year's other figures and to no hull's count.
    () =>
      db
        .select({
          name: boats.name,
          days: sql`count(distinct to_char(${tripsWithDeleted.startsAt} at time zone ${timeZone}::text, 'YYYY-MM-DD'))`.mapWith(
            asInteger,
          ),
        })
        .from(tripsWithDeleted)
        .innerJoin(boats, and(eq(boats.id, tripsWithDeleted.boatId), eq(boats.shopId, shopId)))
        .where(
          and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
        )
        .groupBy(boats.id, boats.name),
    // The times a site was dived, from the day's plan. `trip_dives` carries no
    // `shop_id` of its own (CR-007), so it is reached only through `trips`,
    // and the site is scoped to the shop as well.
    () =>
      db
        .select({
          siteId: diveSites.id,
          name: diveSites.name,
          deletedAt: diveSites.deletedAt,
          times: count(),
        })
        .from(tripDives)
        .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, tripDives.tripId))
        .innerJoin(
          diveSites,
          and(eq(diveSites.id, tripDives.diveSiteId), eq(diveSites.shopId, shopId)),
        )
        .where(
          and(sailedInYear, isNull(tripsWithDeleted.deletedAt), notRehearsal(tripsWithDeleted)),
        )
        .groupBy(diveSites.id, diveSites.name, diveSites.deletedAt),
    // The shop's first day at sea, ever — the "since May" rule's only input.
    () =>
      db
        .select({ startsAt: min(trips.startsAt) })
        .from(trips)
        .where(
          and(
            eq(trips.shopId, shopId),
            ne(trips.status, "cancelled"),
            lte(trips.startsAt, sailedBy),
            notRehearsal(trips),
          ),
        ),
  ]);
}

/**
 * **The shop's year** — one read
 * over the departures that sailed and the divers who boarded them, in the
 * shop's own zone.
 *
 * Why, at length: `docs/engineering/code-notes/features-reports-reporting-year.md`, "getShopYear".
 */
export async function getShopYear(
  db: DbExecutor,
  shopId: string,
  options: { timeZone: string; startsOn: CalendarDate; endsOn: CalendarDate; now?: Date },
): Promise<ShopYearInput> {
  const { timeZone, startsOn, endsOn } = options;
  const now = options.now ?? nowDate();
  const today = calendarDateInTimezone(now, timeZone);
  const year = Number(startsOn.slice(0, 4));
  // Nothing after today is ever drawn: the year is what happened, never what
  // is on the books.
  const lastDay = today < endsOn ? today : endsOn;

  const { from, to } = shopDaysBounds(startsOn, endsOn, timeZone);
  const sailedBy = new Date(now.getTime() - DEPARTURE_BUFFER_MS);

  const [dayRows, diverRows, monthRows, windowDivers, boatRows, siteRows, firstSailed] =
    await shopYearRows(db, { shopId, timeZone, from, to, sailedBy });

  const diversByDay = new Map(diverRows.map((row) => [row.day, row]));
  const days: ShopYearDay[] = dayRows
    .map((row) => ({
      day: row.day,
      boats: row.boats,
      divers: diversByDay.get(row.day)?.divers ?? 0,
      aboard: diversByDay.get(row.day)?.aboard ?? 0,
      seats: Number(row.seats ?? 0),
    }))
    .sort((left, right) => (left.day < right.day ? -1 : left.day > right.day ? 1 : 0));

  const firstSailedAt = firstSailed[0]?.startsAt ?? null;
  const firstSailedDay = firstSailedAt ? calendarDateInTimezone(firstSailedAt, timeZone) : null;
  const openedThisYear =
    firstSailedDay !== null && firstSailedDay > startsOn && firstSailedDay <= lastDay;
  const firstDay = openedThisYear && firstSailedDay ? firstSailedDay : startsOn;

  return {
    year,
    startsOn,
    endsOn,
    firstDay,
    lastDay,
    openedThisYear,
    today,
    divers: windowDivers[0]?.divers ?? 0,
    monthDivers: monthRows.map((row) => ({ month: row.month, divers: row.divers })),
    days: days.filter((day) => day.day >= firstDay),
    boats: boatRows
      .map((row) => ({ name: row.name, days: row.days }))
      .sort((left, right) => right.days - left.days || left.name.localeCompare(right.name)),
    sites: siteRows
      .map((row) => ({
        siteId: row.siteId,
        name: row.name,
        times: row.times,
        live: row.deletedAt === null,
      }))
      .sort((left, right) => right.times - left.times || left.name.localeCompare(right.name)),
  };
}

/** One weekday's booking lead time, in the shop's own zone. */
export type WeekdayLeadTime = {
  /** ISO weekday of the departure, 1 Monday to 7 Sunday. */
  isoWeekday: number;
  /** Seats behind the figure. */
  seats: number;
  /** Half the seats were booked at least this many whole days before the boat left. */
  medianDays: number;
  /** Share of seats booked in the last three days before departure, 0 to 1. */
  lastThreeDaysShare: number;
};

/**
 * **How far ahead each day's boats sell** (glossary "Booking lead time"): every seat that held on a
 * departure that sailed in
 * `[startUtc, endUtc)`, its booking time joined to its departure time,
 * grouped by the departure's weekday in the shop's zone.
 *
 * Boat departures only, never a shore day, a pool session or a course
 * session (dive-domain review F6), and whole calendar days in the shop's zone
 * (N2). Seats that held only (`booked`, checked in or not): a cancelled booking is
 * not a sale. The shop's own rehearsals and deleted departures stay out, as every
 * other Reports figure keeps them out. The caller decides how much history is
 * enough to say anything (`src/features/reports/lead-time.ts`).
 */
export async function bookingLeadTimes(
  db: DbExecutor,
  shopId: string,
  window: { startUtc: Date; endUtc: Date; timeZone: string },
): Promise<WeekdayLeadTime[]> {
  // Calendar days in the shop's zone (dive-domain review N2): booked at 6 pm
  // for the 8 am boat is the night before, a day ahead, not "on the day".
  const leadDays = sql`greatest((${tripsWithDeleted.startsAt} at time zone ${window.timeZone}::text)::date - (${bookings.createdAt} at time zone ${window.timeZone}::text)::date, 0)`;
  const rows = await db
    .select({
      isoWeekday:
        sql`extract(isodow from ${tripsWithDeleted.startsAt} at time zone ${window.timeZone}::text)`.mapWith(
          asInteger,
        ),
      seats: count(bookings.id),
      medianDays: sql`percentile_disc(0.5) within group (order by ${leadDays})`.mapWith(asInteger),
      lastThree: countWhere(sql`${leadDays} < 3`),
    })
    .from(bookings)
    .innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId))
    .where(
      and(
        eq(bookings.shopId, shopId),
        eq(tripsWithDeleted.shopId, shopId),
        inArray(bookings.status, [...ACTIVE_BOOKING_STATUSES]),
        ne(tripsWithDeleted.status, "cancelled"),
        // Boats, as the words say (dive-domain review F6): a course session
        // sells with its course weeks ahead and would pull the boats' figure.
        eq(tripsWithDeleted.diveMode, "boat"),
        isNull(tripsWithDeleted.courseId),
        gte(tripsWithDeleted.startsAt, window.startUtc),
        lt(tripsWithDeleted.startsAt, window.endUtc),
        isNull(tripsWithDeleted.deletedAt),
        notRehearsal(tripsWithDeleted),
      ),
    )
    .groupBy(sql`1`);
  return rows
    .map((row) => {
      const seats = row.seats;
      return {
        isoWeekday: row.isoWeekday,
        seats,
        medianDays: row.medianDays,
        lastThreeDaysShare: seats > 0 ? row.lastThree / seats : 0,
      };
    })
    .sort((left, right) => left.isoWeekday - right.isoWeekday);
}

const issuedFromDeparture = and(
  eq(tripsWithDeleted.id, cards.issuedFromTripId),
  eq(tripsWithDeleted.shopId, cards.shopId),
);

/** The cards this shop issued in a window, by level. */
export type CertifiedHere = {
  total: number;
  byLevel: { level: CertificationLevel; count: number }[];
};

/**
 * **"Certifications issued here"**: the cards this shop's own
 * instructors issued (`issued_by_shop_at`, ADR
 * 20260824-shop-issued-certification-is-verified) in `[startUtc, endUtc)`,
 * anchored to the tap that issued them. A card since deleted is not counted:
 * the shop took it back. Levels in the order the most were issued.
 */
export async function certifiedHere(
  db: DbExecutor,
  shopId: string,
  window: { startUtc: Date; endUtc: Date },
): Promise<CertifiedHere> {
  const rows = await db
    .select({ level: levelCardLevel, count: count() })
    .from(cards)
    .leftJoin(includingDeleted(tripsWithDeleted), issuedFromDeparture)
    .where(
      and(
        eq(cards.shopId, shopId),
        eq(cards.kind, "level"),
        noDepartureOrNotRehearsal(tripsWithDeleted),
        isNotNull(cards.issuedByShopAt),
        isNull(cards.deletedAt),
        gte(cards.issuedByShopAt, window.startUtc),
        lt(cards.issuedByShopAt, window.endUtc),
      ),
    )
    .groupBy(cards.level);
  const byLevel = rows
    .map((row) => ({ level: row.level, count: row.count }))
    .sort((left, right) => right.count - left.count || left.level.localeCompare(right.level));
  return { total: byLevel.reduce((running, row) => running + row.count, 0), byLevel };
}

/** One crew member's year: certifications issued and boat days at sea. */
export type CrewYear = { certified: number; daysAtSea: number };

/**
 * **Each team member's year**: the cards they issued
 * and the shop-local days they were on a departure that sailed, for the Team
 * cards. Days, not departures, the year view's own rule; a departure counts
 * once it has sailed (`DEPARTURE_BUFFER_MS`), and never a cancelled one.
 */
export async function crewYearFacts(
  db: DbExecutor,
  shopId: string,
  options: { timeZone: string; year: number; now: Date },
): Promise<Map<string, CrewYear>> {
  const { timeZone, year, now } = options;
  const from = wallTimeToUtc({ year, month: 1, day: 1, hour: 0, minute: 0 }, timeZone);
  const to = wallTimeToUtc({ year: year + 1, month: 1, day: 1, hour: 0, minute: 0 }, timeZone);
  const sailedBy = new Date(now.getTime() - DEPARTURE_BUFFER_MS);
  const [issued, days] = await queryAll(db, [
    () =>
      db
        .select({ personId: cards.issuedByPersonId, certified: count() })
        .from(cards)
        .leftJoin(includingDeleted(tripsWithDeleted), issuedFromDeparture)
        .where(
          and(
            eq(cards.shopId, shopId),
            eq(cards.kind, "level"),
            noDepartureOrNotRehearsal(tripsWithDeleted),
            isNotNull(cards.issuedByPersonId),
            isNull(cards.deletedAt),
            gte(cards.issuedByShopAt, from),
            lt(cards.issuedByShopAt, to),
          ),
        )
        .groupBy(cards.issuedByPersonId),
    () =>
      db
        .select({
          personId: tripAssignments.personId,
          days: sql`count(distinct to_char(${tripsWithDeleted.startsAt} at time zone ${timeZone}::text, 'YYYY-MM-DD'))`.mapWith(
            asInteger,
          ),
        })
        .from(tripAssignments)
        .innerJoin(
          tripsWithDeleted,
          and(
            and(
              eq(tripsWithDeleted.id, tripAssignments.tripId),
              eq(tripsWithDeleted.shopId, shopId),
            ),
            isNull(tripsWithDeleted.deletedAt),
          ),
        )
        .where(
          and(
            ne(tripsWithDeleted.status, "cancelled"),
            // At sea: boats only, never a shore day or a pool session (review N1).
            eq(tripsWithDeleted.diveMode, "boat"),
            gte(tripsWithDeleted.startsAt, from),
            lt(tripsWithDeleted.startsAt, to),
            lte(tripsWithDeleted.startsAt, sailedBy),
            notRehearsal(tripsWithDeleted),
          ),
        )
        .groupBy(tripAssignments.personId),
  ]);
  const facts = new Map<string, CrewYear>();
  for (const row of issued) {
    if (!row.personId) continue;
    facts.set(row.personId, { certified: row.certified, daysAtSea: 0 });
  }
  for (const row of days) {
    const seen = facts.get(row.personId) ?? { certified: 0, daysAtSea: 0 };
    facts.set(row.personId, { ...seen, daysAtSea: row.days });
  }
  return facts;
}
