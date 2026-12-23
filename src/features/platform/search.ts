import { asText } from "@/db/platform/sql-values";
import type { CourseHit, DiveSiteHit, SearchResults } from "@/lib/platform/search-results";

export type { SearchResults } from "@/lib/platform/search-results";

import { and, asc, desc, eq, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { gearUnitSearchMatch } from "@/db/gear/gear";
import { personNameMatch, personSearchMatch } from "@/db/people/person-search";
import type { GearItemStatus } from "@/db/schema";
import {
  courses,
  diveSites,
  gearItems,
  includingRemoved,
  orders,
  people,
  peopleWithRemoved,
  trips,
  tripsWithDeleted,
  workOrders,
} from "@/db/schema/index";
import { tripPrimarySiteId } from "@/db/trips/trip-primary-site";
import { staffTranslator } from "@/i18n/staff-messages";
import { containsPattern } from "@/lib/platform/like-pattern";
import type { RecentRef } from "@/lib/platform/recent-refs";
import { nowDate } from "@/lib/time/clock";
import { formatDateTimeTz, formatMoneyCents, formatShortDate } from "@/lib/time/format";

const PER_GROUP = 8;
/** One character matches everything; wait for a real query. */
const MIN_QUERY = 2;

/** Exported for the route's no-shop answer; a hand-written copy lost a group. */
export const EMPTY_RESULTS: SearchResults = {
  divers: [],
  trips: [],
  diveSites: [],
  courses: [],
  orders: [],
  gear: [],
  workOrders: [],
};

export async function searchShop(
  db: AppDb,
  {
    shopId,
    rawQuery,
    timeZone,
    locale,
    now = nowDate(),
  }: {
    shopId: string;
    rawQuery: string;
    timeZone: string;
    /** Passed in: a hard-coded default is invisible from the palette. */
    locale: string;
    /** Through the app clock so the e2e frozen instant reaches the ordering. */
    now?: Date;
  },
): Promise<SearchResults> {
  const query = rawQuery.trim();
  if (query.length < MIN_QUERY) return EMPTY_RESULTS;
  const like = containsPattern(query);

  // Nearest to now in either direction: `desc(startsAt)` would spend every slot on the far future. In SQL, since the `LIMIT` truncates.
  const nearestToNow = sql`abs(extract(epoch from ${tripsWithDeleted.startsAt} - ${now}::timestamptz))`;

  // A bare ticket number finds that ticket; a name or tag finds every ticket it is on.
  const ticketNumber = /^#?\d{1,9}$/.test(query) ? Number(query.replace("#", "")) : null;
  const [diverRows, tripRows, diveSiteRows, courseRows, orderRows, gearRows, workOrderRows] =
    await Promise.all([
      db
        .select({
          id: people.id,
          fullName: people.fullName,
          email: people.email,
          phone: people.phone,
        })
        .from(people)
        .where(and(eq(people.shopId, shopId), personSearchMatch(people, { shopId, query })))
        .orderBy(people.fullName)
        .limit(PER_GROUP),
      db
        .select({
          id: tripsWithDeleted.id,
          title: tripsWithDeleted.title,
          startsAt: tripsWithDeleted.startsAt,
          siteName: diveSites.name,
        })
        .from(tripsWithDeleted)
        .leftJoin(diveSites, eq(diveSites.id, tripPrimarySiteId(tripsWithDeleted)))
        .where(
          and(
            eq(tripsWithDeleted.shopId, shopId),
            isNull(tripsWithDeleted.deletedAt),
            or(ilike(tripsWithDeleted.title, like), ilike(diveSites.name, like)),
          ),
        )
        // Equidistant reads upcoming first.
        .orderBy(
          nearestToNow,
          desc(tripsWithDeleted.startsAt),
          asc(tripsWithDeleted.title),
          asc(tripsWithDeleted.id),
        )
        .limit(PER_GROUP),
      db
        .select({ id: diveSites.id, name: diveSites.name })
        .from(diveSites)
        .where(and(eq(diveSites.shopId, shopId), ilike(diveSites.name, like)))
        .orderBy(diveSites.name)
        .limit(PER_GROUP),
      db
        .select({ id: courses.id, slug: courses.slug, title: courses.title })
        .from(courses)
        .where(and(eq(courses.shopId, shopId), ilike(courses.title, like)))
        .orderBy(courses.title)
        .limit(PER_GROUP),
      db
        .select({
          id: orders.id,
          personName:
            sql`coalesce(${peopleWithRemoved.fullName}, nullif(${orders.description}, ''), ${orders.id}::text)`.mapWith(
              asText,
            ),
          description: orders.description,
          totalCents: orders.totalCents,
          currency: orders.currency,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
        .where(
          and(
            eq(orders.shopId, shopId),
            or(personNameMatch(peopleWithRemoved, query), ilike(orders.description, like)),
          ),
        )
        .orderBy(desc(orders.createdAt), asc(orders.description), asc(orders.id))
        .limit(PER_GROUP),
      // The register is opt-in by presence (ADR 20260815-minimal-gear-register): no units, no group, no extra query.
      db
        .select({
          id: gearItems.id,
          label: gearItems.label,
          status: gearItems.status,
          brandModel: gearItems.brandModel,
          serialNumber: gearItems.serialNumber,
        })
        .from(gearItems)
        .where(
          and(
            eq(gearItems.shopId, shopId),
            isNull(gearItems.deletedAt),
            gearUnitSearchMatch(query),
          ),
        )
        .orderBy(gearItems.label)
        .limit(PER_GROUP),
      db
        .select({
          id: workOrders.id,
          number: workOrders.number,
          personName: peopleWithRemoved.fullName,
          unitLabel: gearItems.label,
          reportedProblem: workOrders.reportedProblem,
        })
        .from(workOrders)
        .leftJoin(
          includingRemoved(peopleWithRemoved),
          and(eq(peopleWithRemoved.id, workOrders.personId), eq(peopleWithRemoved.shopId, shopId)),
        )
        .leftJoin(
          gearItems,
          and(eq(gearItems.id, workOrders.gearItemId), eq(gearItems.shopId, shopId)),
        )
        .where(
          and(
            eq(workOrders.shopId, shopId),
            isNull(workOrders.deletedAt),
            or(
              ticketNumber === null ? undefined : eq(workOrders.number, ticketNumber),
              personNameMatch(peopleWithRemoved, query),
              gearUnitSearchMatch(query),
            ),
          ),
        )
        .orderBy(desc(workOrders.number))
        .limit(PER_GROUP),
    ]);

  return toResults(
    { diverRows, tripRows, diveSiteRows, courseRows, orderRows, gearRows, workOrderRows },
    locale,
    timeZone,
  );
}

type Rows = {
  diverRows: { id: string; fullName: string; email: string | null; phone: string | null }[];
  tripRows: { id: string; title: string; startsAt: Date; siteName: string | null }[];
  diveSiteRows: DiveSiteHit[];
  courseRows: CourseHit[];
  orderRows: {
    id: string;
    personName: string;
    totalCents: number;
    currency: string;
    createdAt: Date;
  }[];
  gearRows: {
    id: string;
    label: string;
    status: GearItemStatus;
    brandModel: string | null;
    serialNumber: string | null;
  }[];
  workOrderRows?: {
    id: string;
    number: number;
    personName: string | null;
    unitLabel: string | null;
    reportedProblem: string;
  }[];
};

function toResults(
  { diverRows, tripRows, diveSiteRows, courseRows, orderRows, gearRows, workOrderRows = [] }: Rows,
  locale: string,
  timeZone: string,
): SearchResults {
  const t = staffTranslator(locale);
  return {
    divers: diverRows.map((row) => ({
      id: row.id,
      fullName: row.fullName,
      detail: row.email ?? row.phone ?? null,
    })),
    trips: tripRows.map((row) => {
      const date = formatDateTimeTz(row.startsAt, locale, timeZone);
      return {
        id: row.id,
        title: row.title,
        detail: row.siteName ? `${date} · ${row.siteName}` : date,
      };
    }),
    diveSites: diveSiteRows,
    courses: courseRows,
    orders: orderRows.map((row) => ({
      id: row.id,
      personName: row.personName,
      // The order's own currency: a settled amount is never re-denominated.
      detail: `${formatMoneyCents(row.totalCents, row.currency, locale)} · ${formatShortDate(row.createdAt, locale, timeZone)}`,
    })),
    gear: gearRows.map((row) => ({
      id: row.id,
      label: row.label,
      status: row.status,
      // A serial wins the line when there is one: a recall names it.
      detail: row.serialNumber ?? row.brandModel ?? null,
    })),
    workOrders: workOrderRows.map((row) => ({
      id: row.id,
      label: [t("workOrders.number", { number: row.number }), row.personName ?? row.unitLabel]
        .filter(Boolean)
        .join(" · "),
      detail: row.reportedProblem,
    })),
  };
}

const idsOf = (refs: readonly RecentRef[], kind: RecentRef["kind"]) =>
  refs.filter((ref) => ref.kind === kind).map((ref) => ref.id);

/** The browser keeps only `{kind, id}`; names come from here, shop-scoped, so a removed or erased record drops out. */
export async function resolveRecentRecords(
  db: AppDb,
  shopId: string,
  refs: readonly RecentRef[],
  timeZone: string,
  locale: string,
): Promise<SearchResults> {
  const diverIds = idsOf(refs, "diver");
  const tripIds = idsOf(refs, "trip");
  const orderIds = idsOf(refs, "order");
  const gearIds = idsOf(refs, "gear");
  const none = Promise.resolve([]);
  const [diverRows, tripRows, orderRows, gearRows] = await Promise.all([
    diverIds.length === 0
      ? none
      : db
          .select({
            id: people.id,
            fullName: people.fullName,
            email: people.email,
            phone: people.phone,
          })
          .from(people)
          .where(and(eq(people.shopId, shopId), inArray(people.id, diverIds))),
    tripIds.length === 0
      ? none
      : db
          .select({
            id: trips.id,
            title: trips.title,
            startsAt: trips.startsAt,
            siteName: diveSites.name,
          })
          .from(trips)
          .leftJoin(diveSites, eq(diveSites.id, tripPrimarySiteId(trips)))
          .where(and(eq(trips.shopId, shopId), inArray(trips.id, tripIds))),
    orderIds.length === 0
      ? none
      : db
          .select({
            id: orders.id,
            personName:
              sql`coalesce(${peopleWithRemoved.fullName}, nullif(${orders.description}, ''), ${orders.id}::text)`.mapWith(
                asText,
              ),
            totalCents: orders.totalCents,
            currency: orders.currency,
            createdAt: orders.createdAt,
          })
          .from(orders)
          .leftJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, orders.personId))
          .where(and(eq(orders.shopId, shopId), inArray(orders.id, orderIds))),
    gearIds.length === 0
      ? none
      : db
          .select({
            id: gearItems.id,
            label: gearItems.label,
            status: gearItems.status,
            brandModel: gearItems.brandModel,
            serialNumber: gearItems.serialNumber,
          })
          .from(gearItems)
          .where(
            and(
              eq(gearItems.shopId, shopId),
              isNull(gearItems.deletedAt),
              inArray(gearItems.id, gearIds),
            ),
          ),
  ]);
  return toResults(
    { diverRows, tripRows, diveSiteRows: [], courseRows: [], orderRows, gearRows },
    locale,
    timeZone,
  );
}
