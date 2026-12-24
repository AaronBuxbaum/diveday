import { and, asc, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import {
  activityEvents,
  bookings,
  checkoutsOfEitherPurpose,
  includingDeleted,
  includingRemoved,
  orders,
  people,
  peopleWithRemoved,
  personRoles,
  reviewModerationEvents,
  tripChangeEvents,
  tripReviews,
  tripsWithDeleted,
} from "@/db/schema";
import { STAFF_ROLES } from "@/lib/accounts/authz";
import { log } from "@/lib/platform/log";
import { isUuid } from "@/lib/platform/uuid";
import { type ActivityEntry, DESK_ONLY_CODES } from "@/lib/records/activity";
import type { BoatPaperField } from "@/lib/safety/boat-safety";
import {
  activityCodesOfKind,
  type ShopActivityKind,
  type ShopActivitySource,
} from "@/lib/shop-setup/shop-activity";
import { nowDate } from "@/lib/time/clock";

/**
 * **The shop's activity log** (D5): who refunded, who wrote a seat past a
 * missing card, who moved a departure — one owner-facing read over the
 * append-only trails the product already keeps, plus the few writes that
 * named nobody until it asked.
 *
 * ## One read model, three trails
 *
 * - `activity_events` — the operational trail: seats, crew, notes, exports,
 *   participant-type changes (and the card checks they cleared or overrode),
 *   and now refunds and the schedule builder's acts ({@link recordShopActivity}).
 * - `review_moderation_events` — who published or hid a review.
 * - `trip_change_events` — who moved a meeting point or posted conditions;
 *   only rows a person wrote (`actor_person_id` set), since a line about
 *   "someone" answers nothing.
 *
 * ## Erasure
 *
 * Nothing here stores a name it did not already store, and nothing reads a
 * name the erasure path does not already reach:
 *
 * - an `activity_events` line keeps its names in `params`, which
 *   `anonymizeDiver` rewrites to `ACTIVITY_REDACTED` under exactly the
 *   predicate the diver record reads (booking, actor, subject). Every line
 *   {@link recordShopActivity} writes with a diver's name carries that diver's
 *   `booking_id`, so the sweep finds it by construction; the one that carries
 *   no name (`order_refunded`) carries the customer as `subject_person_id`
 *   for the same reason. Erasing that customer clears the pointer and keeps
 *   the line and its actor: who refunded is a fact about staff.
 * - every other name on a line — the actor's, joined for the other two trails
 *   — is `people.full_name` read live, which erasure overwrites in place.
 * - a review line names no reviewer, and a plan-change line no diver. A
 *   departure's title can name one; erasure retitles a departure only the
 *   erased diver's party was booked on.
 *
 * ## Retention
 *
 * The log shows what the trails still hold; it keeps nothing. An
 * `activity_events` line leaves it the night `RETENTION_DAYS` prunes it
 * (`src/features/records/retention/rules.ts`); a moderation or plan-change row is kept for ever by
 * decision, and so is its line here.
 */

/** One line of the log, as the reader returns it: codes, ids and names. */
export type ShopActivityLine = {
  /** Unique across the three trails: the source prefixes the row id. */
  key: string;
  source: ShopActivitySource;
  /** An `activity_events` code, a moderation action, or a plan-change kind. */
  code: string;
  /** The names an `activity_events` sentence needs; empty for the other two. */
  params: unknown;
  actorPersonId: string | null;
  /** The actor's name as the people row holds it today; null when unknown. */
  actorName: string | null;
  tripId: string | null;
  /** The departure's title, when the line has one. */
  tripTitle: string | null;
  /** Whether that departure is still on the board — a deleted one has no page. */
  tripLive: boolean;
  orderId: string | null;
  /** The person a record-scoped line is about (a note on their record). */
  subjectPersonId: string | null;
  occurredAt: Date;
};

export type ShopActivityFilter = {
  /** Lines this person did. */
  actorPersonId?: string;
  kind?: ShopActivityKind;
  /** Inclusive lower bound. */
  from?: Date;
  /** Exclusive upper bound. */
  to?: Date;
};

/** How many lines a page of the log shows: the list is the page. */
const SHOP_ACTIVITY_PAGE_SIZE = PAGE_SIZE.list;

type LineRow = {
  source: ShopActivitySource;
  id: string;
  code: string;
  params: unknown;
  actor_person_id: string | null;
  trip_id: string | null;
  order_id: string | null;
  subject_person_id: string | null;
  occurred_at: Date | string;
  seq: number | string;
};

/**
 * The union of the three trails under one filter, as a SQL fragment both the
 * page and its count read — so the pager's total is the row query's exact
 * scope (ADR 20260803-one-pagination-model).
 *
 * A source the kind filter rules out is dropped from the union entirely
 * rather than filtered to nothing, and the `activity_events` arm narrows by
 * the kind's own code list.
 */
function linesUnion(shopId: string, filter: ShopActivityFilter): SQL | null {
  const kind = filter.kind;
  const arms: SQL[] = [];
  const bounds = (column: SQL) => {
    const parts: SQL[] = [];
    if (filter.from) parts.push(sql` and ${column} >= ${filter.from.toISOString()}`);
    if (filter.to) parts.push(sql` and ${column} < ${filter.to.toISOString()}`);
    return sql.join(parts, sql``);
  };
  const actor = (column: SQL) =>
    filter.actorPersonId ? sql` and ${column} = ${filter.actorPersonId}` : sql``;

  // The review kind's own `activity_events` codes (the public replies) ride
  // this arm too; a kind with no codes of its own skips it, since an empty
  // code list would otherwise filter nothing.
  const kindCodes = kind ? activityCodesOfKind(kind) : null;
  if (!kindCodes || kindCodes.length > 0) {
    const codes = kindCodes;
    const codeFilter =
      codes && codes.length > 0
        ? sql` and ae.code in (${sql.join(
            codes.map((code) => sql`${code}`),
            sql`, `,
          )})`
        : sql``;
    // Desk-only lines are the crew's same-day handoff, never the log: the
    // same rule as `onTheTrail` in `./operations`.
    arms.push(sql`
      select 'activity' as source, ae.id::text as id, ae.code as code, ae.params as params,
        ae.actor_person_id::text as actor_person_id, ae.trip_id::text as trip_id,
        ae.order_id::text as order_id, ae.subject_person_id::text as subject_person_id,
        ae.occurred_at as occurred_at, ae.seq as seq
      from ${activityEvents} ae
      where ae.shop_id = ${shopId}
        and ae.code not in (${sql.join(
          DESK_ONLY_CODES.map((code) => sql`${code}`),
          sql`, `,
        )})${codeFilter}${actor(sql`ae.actor_person_id`)}${bounds(sql`ae.occurred_at`)}`);
  }
  if (!kind || kind === "reviews") {
    arms.push(sql`
      select 'review' as source, rme.id::text as id, rme.action::text as code,
        '{}'::jsonb as params, rme.recorded_by_person_id::text as actor_person_id,
        null::text as trip_id, null::text as order_id, null::text as subject_person_id,
        rme.occurred_at as occurred_at, 0::bigint as seq
      from ${reviewModerationEvents} rme
      where rme.shop_id = ${shopId}${actor(sql`rme.recorded_by_person_id`)}${bounds(
        sql`rme.occurred_at`,
      )}`);
  }
  if (!kind || kind === "departures") {
    arms.push(sql`
      select 'trip_change' as source, tce.id::text as id, tce.kind::text as code,
        '{}'::jsonb as params, tce.actor_person_id::text as actor_person_id,
        tce.trip_id::text as trip_id, null::text as order_id, null::text as subject_person_id,
        tce.occurred_at as occurred_at, tce.seq as seq
      from ${tripChangeEvents} tce
      where tce.shop_id = ${shopId} and tce.actor_person_id is not null${actor(
        sql`tce.actor_person_id`,
      )}${bounds(sql`tce.occurred_at`)}`);
  }
  if (arms.length === 0) return null;
  return sql.join(arms, sql` union all `);
}

/**
 * One page of the shop's log, newest first.
 *
 * Tenancy is the caller's `shopId` on every arm of the union and on every
 * name and title joined after it: an actor id, trip id or order id that
 * belongs to another shop resolves to nothing rather than to that shop's row.
 * A malformed person id is not a filter that matches nothing but a query that
 * would raise, so it selects nothing instead (`isUuid`).
 */
export async function pagedShopActivity(
  db: AppDb,
  shopId: string,
  filter: ShopActivityFilter = {},
  options: { page?: number; pageSize?: number } = {},
) {
  const usable =
    isUuid(shopId) && (filter.actorPersonId === undefined || isUuid(filter.actorPersonId));
  const union = usable ? linesUnion(shopId, filter) : null;
  const page = await offsetPage<LineRow>({
    page: options.page,
    pageSize: options.pageSize ?? SHOP_ACTIVITY_PAGE_SIZE,
    countRows: async () => {
      if (!union) return 0;
      const result = await db.execute<{ total: number }>(
        sql`select count(*)::int as total from (${union}) lines`,
      );
      return Number(result.rows[0]?.total ?? 0);
    },
    fetchRows: async (offset, limit) => {
      if (!union) return [];
      // Newest first; within one instant the trail's own `seq` decides, and
      // the source name keeps two trails' ties in a stable order.
      const result = await db.execute<LineRow>(
        sql`select * from (${union}) lines
          order by occurred_at desc, source asc, seq desc, id asc
          limit ${limit} offset ${offset}`,
      );
      return result.rows;
    },
  });

  const actorIds = unique(page.rows.map((row) => row.actor_person_id));
  const tripIds = unique(page.rows.map((row) => row.trip_id));
  const [actors, tripRows] = await Promise.all([
    actorIds.length > 0
      ? db
          .select({ id: peopleWithRemoved.id, name: peopleWithRemoved.fullName })
          .from(includingRemoved(peopleWithRemoved))
          .where(and(eq(peopleWithRemoved.shopId, shopId), inArray(peopleWithRemoved.id, actorIds)))
      : Promise.resolve([]),
    tripIds.length > 0
      ? db
          .select({
            id: tripsWithDeleted.id,
            title: tripsWithDeleted.title,
            deletedAt: tripsWithDeleted.deletedAt,
          })
          .from(includingDeleted(tripsWithDeleted))
          .where(and(eq(tripsWithDeleted.shopId, shopId), inArray(tripsWithDeleted.id, tripIds)))
      : Promise.resolve([]),
  ]);
  const actorName = new Map(actors.map((actor) => [actor.id, actor.name]));
  const trip = new Map(tripRows.map((row) => [row.id, row]));

  return {
    ...page,
    rows: page.rows.map((row): ShopActivityLine => {
      const tripRow = row.trip_id ? trip.get(row.trip_id) : undefined;
      return {
        key: `${row.source}:${row.id}`,
        source: row.source,
        code: row.code,
        params: row.params,
        actorPersonId: row.actor_person_id,
        actorName: row.actor_person_id ? (actorName.get(row.actor_person_id) ?? null) : null,
        tripId: tripRow ? tripRow.id : null,
        tripTitle: tripRow?.title ?? null,
        tripLive: tripRow ? tripRow.deletedAt === null : false,
        orderId: row.order_id,
        subjectPersonId: row.subject_person_id,
        occurredAt: row.occurred_at instanceof Date ? row.occurred_at : new Date(row.occurred_at),
      };
    }),
  };
}

function unique(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== null))];
}

/**
 * The people the log's "Who" filter offers: everyone in the shop holding a
 * staff role, name-sorted. A diver who claimed their own seat is an actor in
 * the trail too, but the filter is the owner's question about their team.
 */
export async function listShopActivityPeople(db: AppDb, shopId: string) {
  if (!isUuid(shopId)) return [];
  const rows = await db
    .selectDistinct({ id: people.id, name: people.fullName })
    .from(people)
    .innerJoin(personRoles, eq(personRoles.personId, people.id))
    .where(and(eq(people.shopId, shopId), inArray(personRoles.role, [...STAFF_ROLES])))
    .orderBy(asc(people.fullName), asc(people.id));
  return rows;
}

/**
 * The acts that named nobody until the log asked, and the one object each is
 * about. The names the sentence needs are looked up here, inside the shop, so
 * a caller cannot file a line about another tenant's seat or departure.
 */
export type ShopActivityWrite =
  | {
      code:
        | "order_refunded"
        | "order_paid_cash"
        | "order_paid_card_machine"
        | "order_paid_room_charge"
        | "counter_payment_not_recorded"
        | "counter_payment_not_recorded_paid_online";
      orderId: string;
    }
  | { code: "paid_after_close_refunded"; checkoutId: string }
  | {
      code:
        | "seat_refunded"
        | "payment_waived"
        | "payment_marked_refunded"
        | "payment_balance_written_off"
        | "party_marked_paid"
        | "dashboard_refund_matched"
        | "payment_hold_handled";
      bookingId: string;
    }
  | {
      code:
        | "departure_added"
        | "series_added"
        | "departure_moved"
        | "departure_copied"
        | "departure_deleted";
      tripId: string;
    }
  | {
      code: "departure_boat_changed";
      tripId: string;
      fromBoat: string | null;
      toBoat: string | null;
      snapshot: "refreshed" | "kept" | "none";
    }
  | {
      code: "review_replied" | "review_reply_edited" | "review_reply_deleted";
      reviewId: string;
    }
  | {
      /** Provider name, event count and the start day: nothing that names a diver or a checkout. */
      code: "integration_backfill_sent";
      provider: string;
      count: number;
      since: string;
    }
  | {
      /** A boat's certificate or paper field, before and after (records review 2). */
      code: "boat_papers_changed";
      boat: string;
      field: BoatPaperField;
      from: string;
      to: string;
    }
  | {
      code:
        | "shore_alert_contact_set"
        | "shore_alert_contact_changed"
        | "shore_alert_contact_cleared"
        | "bookkeeper_email_set"
        | "bookkeeper_email_changed"
        | "bookkeeper_email_cleared"
        | "bookkeeper_email_vouched";
    };

/** The line for counter money on an order, by how it was taken. */
export function counterPaymentActivity(
  orderId: string,
  collection: "cash" | "card_machine" | "room_charge",
): ShopActivityWrite {
  return { code: `order_paid_${collection}`, orderId };
}

/**
 * The line for a held counter payment that recorded nothing when its hold
 * ended: the order was no longer open, most
 * often because the diver paid the invoice online inside the hold. Written
 * under the tapper's name, because nobody else knows the money is in the
 * drawer.
 */
export function counterPaymentNotRecordedActivity(
  orderId: string,
  paidOnline: boolean,
): ShopActivityWrite {
  return {
    code: paidOnline ? "counter_payment_not_recorded_paid_online" : "counter_payment_not_recorded",
    orderId,
  };
}

/**
 * Write one of {@link ShopActivityWrite}'s lines. Returns whether it was
 * written: an id that is not this shop's — or an actor who is not — writes
 * nothing, and the act it describes has already happened either way, so a
 * caller never fails the act over its line.
 *
 * Every line naming a diver carries that diver's `booking_id`, which is the
 * handle `anonymizeDiver` redacts it by.
 */
export async function recordShopActivity(
  db: DbExecutor,
  input: { shopId: string; actorPersonId: string; write: ShopActivityWrite },
): Promise<boolean> {
  try {
    return await writeShopActivity(db, input);
  } catch (error) {
    // The act already happened (a refund may have moved money): a failed
    // line is logged, never surfaced as a failed act. Codes and ids only.
    log("shop_activity.write_failed", "error", {
      shopId: input.shopId,
      code: input.write.code,
      error: error instanceof Error ? error.name : "unknown",
    });
    return false;
  }
}

/**
 * {@link recordShopActivity} from inside the transaction of the act it
 * describes: the line goes in its own savepoint, so a refused insert
 * rolls back only the line and never aborts the act. A plain try/catch is not
 * enough inside a transaction — on Postgres a failed statement poisons the
 * whole block until it is rolled back (the same reason `findOrCreatePerson`
 * inserts in a savepoint).
 */
export async function recordShopActivityWithin(
  tx: DbExecutor,
  input: { shopId: string; actorPersonId: string; write: ShopActivityWrite },
): Promise<boolean> {
  try {
    return await tx.transaction((savepoint) => writeShopActivity(savepoint, input));
  } catch (error) {
    log("shop_activity.write_failed", "error", {
      shopId: input.shopId,
      code: input.write.code,
      error: error instanceof Error ? error.name : "unknown",
    });
    return false;
  }
}

type ActivityLine = {
  tripId: string | null;
  bookingId: string | null;
  orderId: string | null;
  subjectPersonId: string | null;
  entry: ActivityEntry;
};

/** The order the line is about, and its payer. */
async function orderLine(
  db: DbExecutor,
  shopId: string,
  actorName: string,
  write: Extract<ShopActivityWrite, { orderId: string }>,
): Promise<ActivityLine | null> {
  if (!isUuid(write.orderId)) return null;
  const [order] = await db
    .select({ id: orders.id, personId: orders.personId })
    .from(orders)
    .where(and(eq(orders.id, write.orderId), eq(orders.shopId, shopId)))
    .limit(1);
  if (!order) return null;
  return {
    tripId: null,
    bookingId: null,
    orderId: order.id,
    subjectPersonId: order.personId,
    entry: { code: write.code, params: { actor: actorName } },
  };
}

/** The departure a checkout paid after it closed was for. */
async function closedCheckoutLine(
  db: DbExecutor,
  shopId: string,
  actorName: string,
  write: Extract<ShopActivityWrite, { checkoutId: string }>,
): Promise<ActivityLine | null> {
  if (!isUuid(write.checkoutId)) return null;
  const [checkout] = await db
    .select({ tripId: checkoutsOfEitherPurpose.tripId })
    .from(checkoutsOfEitherPurpose)
    .where(
      and(
        eq(checkoutsOfEitherPurpose.id, write.checkoutId),
        eq(checkoutsOfEitherPurpose.shopId, shopId),
      ),
    )
    .limit(1);
  if (!checkout) return null;
  return {
    tripId: checkout.tripId,
    bookingId: null,
    orderId: null,
    subjectPersonId: null,
    entry: { code: write.code, params: { actor: actorName } },
  };
}

/** The seat, its departure and its diver. */
async function seatLine(
  db: DbExecutor,
  shopId: string,
  actorName: string,
  write: Extract<ShopActivityWrite, { bookingId: string }>,
): Promise<ActivityLine | null> {
  if (!isUuid(write.bookingId)) return null;
  const [seat] = await db
    .select({ id: bookings.id, tripId: bookings.tripId, diver: peopleWithRemoved.fullName })
    .from(bookings)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, bookings.personId))
    .where(and(eq(bookings.id, write.bookingId), eq(bookings.shopId, shopId)))
    .limit(1);
  if (!seat) return null;
  return {
    tripId: seat.tripId,
    bookingId: seat.id,
    orderId: null,
    subjectPersonId: null,
    entry: { code: write.code, params: { actor: actorName, diver: seat.diver } },
  };
}

/** The departure a review is about, never its reviewer. */
async function reviewLine(
  db: DbExecutor,
  shopId: string,
  actorName: string,
  write: Extract<ShopActivityWrite, { reviewId: string }>,
): Promise<ActivityLine | null> {
  if (!isUuid(write.reviewId)) return null;
  const [review] = await db
    .select({ tripId: tripReviews.tripId })
    .from(tripReviews)
    .where(and(eq(tripReviews.id, write.reviewId), eq(tripReviews.shopId, shopId)))
    .limit(1);
  if (!review) return null;
  // The departure the review is about, and no reviewer: a review line names
  // nobody but the staffer who acted (see the module's Erasure note).
  return {
    tripId: review.tripId,
    bookingId: null,
    orderId: null,
    subjectPersonId: null,
    entry: { code: write.code, params: { actor: actorName } },
  };
}

/** The departure itself, deleted or not. */
async function departureLine(
  db: DbExecutor,
  shopId: string,
  actorName: string,
  write: Extract<ShopActivityWrite, { tripId: string }>,
): Promise<ActivityLine | null> {
  if (!isUuid(write.tripId)) return null;
  const [departure] = await db
    .select({ id: tripsWithDeleted.id })
    .from(includingDeleted(tripsWithDeleted))
    .where(and(eq(tripsWithDeleted.id, write.tripId), eq(tripsWithDeleted.shopId, shopId)))
    .limit(1);
  if (!departure) return null;
  return {
    tripId: departure.id,
    bookingId: null,
    orderId: null,
    subjectPersonId: null,
    entry:
      write.code === "departure_boat_changed"
        ? {
            code: write.code,
            params: {
              actor: actorName,
              fromBoat: write.fromBoat ?? "",
              toBoat: write.toBoat ?? "",
              hasFromBoat: write.fromBoat === null ? "no" : "yes",
              hasToBoat: write.toBoat === null ? "no" : "yes",
              snapshot: write.snapshot,
            },
          }
        : { code: write.code, params: { actor: actorName } },
  };
}

/** What one act writes down, or null when an id it names is not this shop's. */
async function activityLineOf(
  db: DbExecutor,
  shopId: string,
  actorName: string,
  write: ShopActivityWrite,
): Promise<ActivityLine | null> {
  if ("orderId" in write) return orderLine(db, shopId, actorName, write);
  if (write.code === "paid_after_close_refunded")
    return closedCheckoutLine(db, shopId, actorName, write);
  if ("bookingId" in write) return seatLine(db, shopId, actorName, write);
  if (write.code === "integration_backfill_sent") {
    return {
      tripId: null,
      bookingId: null,
      orderId: null,
      subjectPersonId: null,
      entry: {
        code: write.code,
        params: {
          actor: actorName,
          provider: write.provider,
          count: String(write.count),
          since: write.since,
        },
      },
    };
  }
  if ("reviewId" in write) return reviewLine(db, shopId, actorName, write);
  if ("tripId" in write) return departureLine(db, shopId, actorName, write);
  if (write.code === "boat_papers_changed") {
    return {
      tripId: null,
      bookingId: null,
      orderId: null,
      subjectPersonId: null,
      entry: {
        code: write.code,
        params: {
          actor: actorName,
          boat: write.boat,
          field: write.field,
          from: write.from,
          to: write.to,
        },
      },
    };
  }
  // A shop-level line about the shop's own settings (the shore contact's
  // alert address, H-20261014-stale-roll-call-recipients): naming nobody but the staffer who acted, and
  // never the address.
  return {
    tripId: null,
    bookingId: null,
    orderId: null,
    subjectPersonId: null,
    entry: { code: write.code, params: { actor: actorName } },
  };
}

async function writeShopActivity(
  db: DbExecutor,
  input: { shopId: string; actorPersonId: string; write: ShopActivityWrite },
): Promise<boolean> {
  const { shopId, actorPersonId, write } = input;
  if (!isUuid(shopId) || !isUuid(actorPersonId)) return false;
  const [actor] = await db
    .select({ name: people.fullName })
    .from(people)
    .where(and(eq(people.id, actorPersonId), eq(people.shopId, shopId)))
    .limit(1);
  if (!actor) return false;

  const values = await activityLineOf(db, shopId, actor.name, write);
  if (!values) return false;

  await db.insert(activityEvents).values({
    shopId,
    tripId: values.tripId,
    bookingId: values.bookingId,
    orderId: values.orderId,
    subjectPersonId: values.subjectPersonId,
    actorPersonId,
    code: values.entry.code,
    params: values.entry.params,
    occurredAt: nowDate(),
  });
  return true;
}
