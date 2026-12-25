import { and, asc, count, eq, gte, inArray, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { personSearchMatch } from "@/db/people/person-search";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { asInstant } from "@/db/platform/sql-values";
import {
  bookings,
  cards,
  includingDeleted,
  includingRemoved,
  peopleWithRemoved,
  personRoles,
  priorVisits,
  tripsWithDeleted,
} from "@/db/schema/index";
import { diveDay } from "@/db/trips/dive-days";
import { seatNotCancelled } from "@/db/trips/trips";
import { CARD_KINDS } from "@/lib/certifications/card-kinds";
import {
  DID_NOT_HAPPEN_PATTERN,
  LAPSED_REGULAR_MIN_DAYS,
  lapsedRegularCutoff,
} from "@/lib/people/prior-visits";
import { isOneOf } from "@/lib/platform/is-one-of";
import { nowDate } from "@/lib/time/clock";
import { shopDayBounds } from "@/lib/time/zoned";

const DIVER_PAGE_SIZE = PAGE_SIZE.list;

/**
 * The diver roster stays server-fed: search is `personSearchMatch`
 * (`src/db/people/person-search.ts`) over the columns the front desk actually types
 * (name, email, phone — the same predicate the command palette and the counter
 * use, so a number copied off one of them finds the row on all of them), and
 * pages are bounded so a shop with thousands of records costs one page, not the
 * whole table.
 */
/**
 * Named roster views for common front-desk jobs. Deliberately code-defined, not
 * a per-shop table: they are the three questions the counter actually asks of
 * the roster — who is on a boat today, whose paperwork needs a staffer, and who
 * still owes a safety contact. Each is a cheap WHERE clause applied to both the
 * page and its count, so filtering never breaks the paging.
 */
export type DiverFilter =
  | "all"
  | "diving_today"
  | "needs_attention"
  | "missing_contact"
  | "not_back"
  | "lapsed_regulars"
  | "removed";

const DIVER_FILTERS = [
  "all",
  "diving_today",
  "needs_attention",
  "missing_contact",
  // Dived with the shop, and not in the last twelve months: the list a shop
  // pulls to fill a quiet week.
  "not_back",
  // Three or more dive days with the shop and none in twelve months: the
  // regulars a shop may want to call. Staff decide; nothing is sent.
  "lapsed_regulars",
  // The one view that leaves the active roster behind. Removal is reversible
  // by design (`restoreDiver`), but until this existed nothing in the UI could
  // *find* a removed diver — they vanished from the list, matched no search,
  // and the record's own URL 404'd, so the undo was a few seconds long and
  // then gone forever. This is a way back to the record, not an un-removal:
  // every operational surface (booking pickers, manifests, Today) still reads
  // `isNull(deletedAt)` and is untouched by it.
  "removed",
] as const;

export function isDiverFilter(value: string | undefined): value is DiverFilter {
  return isOneOf(DIVER_FILTERS, value);
}

/** How long without a dive puts a diver in "Not back in 12 months". */
const NOT_BACK_MONTHS = 12;

/**
 * The roster's order: by name (the default, filed under letters) or by the
 * last time the diver went out with the shop, most recent first.
 */
export type DiverSort = "name" | "last_dived";

export function isDiverSort(value: string | undefined): value is DiverSort {
  return value === "name" || value === "last_dived";
}

/**
 * **When this diver last went out with the shop**: the latest departure that
 * counts as a dive day for them (`diveDay`, the one rule every reader of dive
 * days calls) and has left, or the latest visit the importer brought across,
 * whichever is later. Null for a diver who has never been out. An imported
 * visit is a calendar day with no time, read as noon UTC so it prints as the
 * same day in every shop zone from UTC-11 to UTC+11.
 *
 * Correlated on `people.id`, so it reads one diver's rows per roster row and
 * is only ever asked of the page (or the bounded export), never the table.
 */
function lastDivedAtSql(shopId: string, now: Date) {
  return sql`greatest(
    (select max(${tripsWithDeleted.startsAt}) from ${bookings}
      inner join ${tripsWithDeleted} on ${tripsWithDeleted.id} = ${bookings.tripId} and ${tripsWithDeleted.shopId} = ${bookings.shopId}
      where ${bookings.shopId} = ${shopId} and ${bookings.personId} = ${peopleWithRemoved.id}
        and ${tripsWithDeleted.startsAt} < ${now.toISOString()}::timestamptz and ${diveDay(tripsWithDeleted)}),
    (select max((${priorVisits.visitedOn} + time '12:00')::timestamp at time zone 'UTC') from ${priorVisits}
      where ${priorVisits.shopId} = ${shopId} and ${priorVisits.personId} = ${peopleWithRemoved.id})
  )`
    .mapWith(asInstant)
    .nullable();
}

/**
 * **How many dive days this diver has had with the shop** (glossary **Dive
 * day**), the way `diveDayOrdinal` counts them: distinct shop-local calendar
 * days across their dive-day bookings that have left and the imported visits
 * that did not fail to happen. Correlated on `people.id` like
 * `lastDivedAtSql`, so it is only asked inside the roster's own WHERE.
 */
function diveDayCountSql(shopId: string, timeZone: string, now: Date) {
  return sql`(select count(*) from (
    select (${tripsWithDeleted.startsAt} at time zone ${timeZone})::date as day from ${bookings}
      inner join ${tripsWithDeleted} on ${tripsWithDeleted.id} = ${bookings.tripId} and ${tripsWithDeleted.shopId} = ${bookings.shopId}
      where ${bookings.shopId} = ${shopId} and ${bookings.personId} = ${peopleWithRemoved.id}
        and ${tripsWithDeleted.startsAt} < ${now.toISOString()}::timestamptz and ${diveDay(tripsWithDeleted)}
    union
    select ${priorVisits.visitedOn}::date as day from ${priorVisits}
      where ${priorVisits.shopId} = ${shopId} and ${priorVisits.personId} = ${peopleWithRemoved.id}
        and coalesce(${priorVisits.statusLabel}, '') !~* ${DID_NOT_HAPPEN_PATTERN}
  ) as dive_days)`;
}

/** The instant before which a last dive counts as "not back". */
export function notBackCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - NOT_BACK_MONTHS);
  return cutoff;
}

/**
 * Which side of the removal line a view looks at.
 *
 * Erased records are deliberately absent from *both*: `restoreDiver` refuses
 * them and `people_anonymized_stays_removed` refuses them again at the
 * database, so listing one under a view whose only affordance is Restore would
 * be a button that can never work (ADR 20260802-diver-data-erasure).
 */
function removalScope(filter: DiverFilter) {
  return filter === "removed"
    ? and(isNotNull(peopleWithRemoved.deletedAt), isNull(peopleWithRemoved.anonymizedAt))
    : isNull(peopleWithRemoved.deletedAt);
}

function diverFilterCondition(
  db: AppDb,
  filter: DiverFilter,
  context: { shopId: string; timeZone: string; now: Date },
) {
  const { shopId } = context;
  // "Removed" narrows by `deleted_at` alone (see `removalScope`) — there is no
  // second question to ask of a record that is off the active roster.
  if (filter === "removed") return undefined;
  if (filter === "not_back") {
    return sql`${lastDivedAtSql(shopId, context.now)} < ${notBackCutoff(context.now).toISOString()}::timestamptz`;
  }
  if (filter === "lapsed_regulars") {
    return and(
      sql`${diveDayCountSql(shopId, context.timeZone, context.now)} >= ${LAPSED_REGULAR_MIN_DAYS}`,
      sql`${lastDivedAtSql(shopId, context.now)} < ${lapsedRegularCutoff(context.now).toISOString()}::timestamptz`,
    );
  }
  if (filter === "missing_contact") {
    // "On file" needs both a name and a phone (glossary — Emergency contact), so
    // a hole in either lands the diver in this view.
    return or(
      isNull(peopleWithRemoved.emergencyContactName),
      eq(peopleWithRemoved.emergencyContactName, ""),
      isNull(peopleWithRemoved.emergencyContactPhone),
      eq(peopleWithRemoved.emergencyContactPhone, ""),
    );
  }
  if (filter === "needs_attention") {
    // The same evidence the "pending review" / "to confirm" badges on each row
    // are counted from (`summarizeDivers`), asked as a WHERE clause so the
    // count and the page agree. A diver appears once however many cards they
    // have waiting — the view answers "who", the badges answer "how many".
    //
    // Every kind of card carries the same two shapes — a card awaiting review,
    // and an imported card awaiting its one-tap confirm (ADR
    // 20260724-import-verified-cards) — so one read of `cards` names all three
    // kinds and asks both.
    return inArray(
      peopleWithRemoved.id,
      db
        .select({ personId: cards.personId })
        .from(cards)
        .where(
          and(
            inArray(cards.kind, CARD_KINDS),
            eq(cards.shopId, shopId),
            isNull(cards.deletedAt),
            or(
              eq(cards.status, "pending"),
              and(isNotNull(cards.importedAt), isNull(cards.reviewedAt)),
            ),
          ),
        ),
    );
  }
  if (filter === "diving_today") {
    // "Today" is the *shop's* calendar day, not the server's — `shopDayBounds`
    // resolves it to the exact UTC pair so this narrows a COUNT(*) correctly
    // with no second JS pass. A cancelled seat or a cancelled departure is not a dive.
    const day = shopDayBounds(context.now, context.timeZone);
    return inArray(
      peopleWithRemoved.id,
      db
        .select({ personId: bookings.personId })
        .from(bookings)
        .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
        .where(
          and(
            eq(tripsWithDeleted.shopId, shopId),
            eq(tripsWithDeleted.status, "scheduled"),
            seatNotCancelled,
            gte(tripsWithDeleted.startsAt, day.from),
            lt(tripsWithDeleted.startsAt, day.to),
          ),
        ),
    );
  }
  return undefined;
}

type RosterOptions = {
  query?: string;
  filter?: DiverFilter;
  timeZone?: string;
  now?: Date;
};

/** The roster's WHERE: shop, divers only, the removal side, the view and the search. */
function rosterScope(db: AppDb, shopId: string, options: RosterOptions) {
  const filter = options.filter ?? "all";
  const timeZone = options.timeZone ?? "UTC";
  const now = options.now ?? nowDate();
  return and(
    eq(peopleWithRemoved.shopId, shopId),
    eq(personRoles.role, "diver"),
    removalScope(filter),
    diverFilterCondition(db, filter, { shopId, timeZone, now }),
    personSearchMatch(peopleWithRemoved, { shopId, query: options.query?.trim() ?? "" }),
  );
}

/** Name then id, or most recent dive first with the never-dived last; both total orders. */
function rosterOrder(sort: DiverSort | undefined, lastDivedAt: ReturnType<typeof lastDivedAtSql>) {
  return sort === "last_dived"
    ? [
        sql`${lastDivedAt} desc nulls last`,
        asc(peopleWithRemoved.fullName),
        asc(peopleWithRemoved.id),
      ]
    : [asc(peopleWithRemoved.fullName), asc(peopleWithRemoved.id)];
}

export async function listDiverSummaries(
  db: AppDb,
  shopId: string,
  options: {
    query?: string;
    page?: number;
    limit?: number;
    filter?: DiverFilter;
    /** The shop's own timezone — what "diving today" is measured against. */
    timeZone?: string;
    now?: Date;
    sort?: DiverSort;
  } = {},
) {
  const now = options.now ?? nowDate();
  const scope = rosterScope(db, shopId, { ...options, now });
  const lastDivedAt = lastDivedAtSql(shopId, now);

  // Offset rather than keyset. The roster used to page forward-only by cursor,
  // which meant a staffer three pages into "who is missing a safety contact"
  // could only start over — there was no way back one page, and no way to say
  // where they were. Name-then-id is a total order, so an offset lands exactly
  // where "Page 3 of 7" claims (ADR 20260803-one-pagination-model).
  const page = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? DIVER_PAGE_SIZE,
    countRows: async () => {
      const [counted] = await db
        .select({ total: count() })
        .from(includingRemoved(peopleWithRemoved))
        .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
        .where(scope);
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({ person: peopleWithRemoved, lastDivedAt })
        .from(includingRemoved(peopleWithRemoved))
        .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
        .where(scope)
        .orderBy(...rosterOrder(options.sort, lastDivedAt))
        .limit(limit)
        .offset(offset),
  });

  // The roster list renders in the browser, so the whole row would ship
  // there. Drop at the boundary rather than relying on the UI not to show it:
  // every diver's date of birth (some of them minors'), their dive-insurance
  // policy identifier, and their emergency contact (a third party's name and
  // number, never the diver's own) are things the roster does not render and
  // has no business handing out. The importer now fills those columns
  // roster-wide in one click, so what used to be incidental is systemic
  // (`security-reviewer` finding).
  return {
    divers: page.rows.map((row) => ({
      ...row.person,
      lastDivedAt: row.lastDivedAt,
      dateOfBirth: null,
      diveInsurance: null,
      emergencyContactName: null,
      emergencyContactPhone: null,
    })),
    total: page.total,
    page: page.page,
    pageCount: page.pageCount,
    pageSize: page.pageSize,
  };
}
