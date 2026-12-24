import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  sql,
} from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { offsetPage, PAGE_SIZE } from "@/db/platform/paging";
import { queryAll } from "@/db/platform/query-helpers";
import { asInteger } from "@/db/platform/sql-values";
import {
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  type Deal,
  type DealStatus,
  deals,
  includingRemoved,
  interests,
  peopleWithRemoved,
  shops,
  trips,
} from "@/db/schema/index";
import { nowDate } from "@/lib/time/clock";

/** `deals_trip_shape` holds that it has a trip (ADR 20261103-a-deal-is-one-row). */
export type TripLastMinutePromo = Deal & {
  tripId: string;
  status: Exclude<DealStatus, "disabled">;
  expiresAt: Date;
};

function lastMinuteDeal(row: Deal): TripLastMinutePromo {
  if (row.tripId === null || row.status === "disabled" || row.expiresAt === null) {
    throw new Error(`deal ${row.id} is not a last-minute deal`);
  }
  return { ...row, tripId: row.tripId, status: row.status, expiresAt: row.expiresAt };
}

/** Every blast sent for one trip, newest first — the staff page's send history. */
export async function listTripLastMinutePromos(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<TripLastMinutePromo[]> {
  const rows = await db
    .select()
    .from(deals)
    .where(and(eq(deals.shopId, shopId), eq(deals.tripId, tripId)))
    .orderBy(desc(deals.createdAt), asc(deals.code), asc(deals.id));
  return rows.map(lastMinuteDeal);
}

export type TripLastMinutePromoRecipientItem = {
  promoId: string;
  personId: string;
  fullName: string;
  email: string;
  createdAt: Date;
};

/** The departure rows the offer wrote when it went out (`interests.promo_id`). */
export async function listTripLastMinutePromoRecipients(
  db: DbExecutor,
  shopId: string,
  tripId: string,
): Promise<TripLastMinutePromoRecipientItem[]> {
  const rows = await db
    .select({
      promoId: interests.promoId,
      personId: interests.personId,
      fullName: peopleWithRemoved.fullName,
      email: peopleWithRemoved.email,
      dealOfferedAt: interests.dealOfferedAt,
    })
    .from(interests)
    .innerJoin(deals, eq(deals.id, interests.promoId))
    .innerJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, interests.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(
      and(
        eq(interests.shopId, shopId),
        eq(interests.scope, "departure"),
        eq(deals.tripId, tripId),
        // Who the deal went to, not who was merely stamped with it: an offer
        // whose mail never left carries no `deal_offered_at`.
        isNotNull(interests.dealOfferedAt),
      ),
    )
    .orderBy(asc(interests.dealOfferedAt), asc(peopleWithRemoved.fullName));
  return rows.flatMap((row) =>
    row.promoId && row.personId && row.email && row.dealOfferedAt
      ? [
          {
            promoId: row.promoId,
            personId: row.personId,
            fullName: row.fullName,
            email: row.email,
            createdAt: row.dealOfferedAt,
          },
        ]
      : [],
  );
}

export type OutstandingLastMinutePromo = TripLastMinutePromo & {
  tripTitle: string;
  tripStartsAt: Date;
};

const TRIP_DEAL_PAGE_SIZE = PAGE_SIZE.list;

export type OutstandingLastMinutePromoPage = {
  deals: OutstandingLastMinutePromo[];
  page: number;
  pageCount: number;
  pageSize: number;
  total: number;
};

/**
 * Every live trip code in the shop, soonest to expire first, so a forgotten code is seen. `now`
 * bounds the count as well as the rows, or the pager would count expired deals.
 */
export async function listOutstandingLastMinutePromos(
  db: DbExecutor,
  shopId: string,
  now: Date = nowDate(),
  options: { page?: number; limit?: number } = {},
): Promise<OutstandingLastMinutePromoPage> {
  const scope = and(eq(deals.shopId, shopId), eq(deals.status, "active"), gt(deals.expiresAt, now));

  const paged = await offsetPage({
    page: options.page,
    pageSize: options.limit ?? TRIP_DEAL_PAGE_SIZE,
    countRows: async () => {
      const [counted] = await db
        .select({ total: count() })
        .from(deals)
        .innerJoin(trips, and(eq(trips.id, deals.tripId), eq(trips.shopId, deals.shopId)))
        .where(scope);
      return counted?.total ?? 0;
    },
    fetchRows: async (offset, limit) =>
      db
        .select({
          promo: deals,
          tripTitle: trips.title,
          tripStartsAt: trips.startsAt,
        })
        .from(deals)
        .innerJoin(trips, and(eq(trips.id, deals.tripId), eq(trips.shopId, deals.shopId)))
        .where(scope)
        .orderBy(asc(deals.expiresAt), asc(trips.startsAt), asc(trips.title), asc(deals.id))
        .limit(limit)
        .offset(offset),
  });

  return {
    deals: paged.rows.map(({ promo, tripTitle, tripStartsAt }) => ({
      ...lastMinuteDeal(promo),
      tripTitle,
      tripStartsAt,
    })),
    page: paged.page,
    pageCount: paged.pageCount,
    pageSize: paged.pageSize,
    total: paged.total,
  };
}

/** Only for this exact trip; null for any mismatch, since the code simply doesn't apply either way. */
export async function getActiveTripPromoByCode(
  db: DbExecutor,
  input: { shopId: string; tripId: string; code: string; now?: Date },
): Promise<TripLastMinutePromo | null> {
  const code = input.code.trim().toUpperCase();
  if (!code) return null;
  // A deal already sent stops applying once the shop switches the last-minute
  // list off (the Features page); the row is kept for when it comes back on.
  const [row] = await db
    .select({ promo: deals })
    .from(deals)
    .innerJoin(shops, and(eq(shops.id, deals.shopId), eq(shops.lastMinuteListEnabled, true)))
    .where(
      and(
        eq(deals.shopId, input.shopId),
        eq(deals.tripId, input.tripId),
        eq(deals.code, code),
        eq(deals.status, "active"),
        gt(deals.expiresAt, input.now ?? nowDate()),
      ),
    )
    .limit(1);
  return row ? lastMinuteDeal(row.promo) : null;
}

/** Trip ids among `tripIds` that have never had an `active` last-minute deal. */
export async function tripIdsNeverSentLastMinuteDeal(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Set<string>> {
  if (tripIds.length === 0) return new Set();
  const sent = await db
    .select({ tripId: deals.tripId })
    .from(deals)
    .where(
      and(eq(deals.shopId, shopId), inArray(deals.tripId, tripIds), eq(deals.status, "active")),
    );
  const alreadySent = new Set(sent.flatMap((row) => (row.tripId ? [row.tripId] : [])));
  return new Set(tripIds.filter((id) => !alreadySent.has(id)));
}

/** Scheduled public boat departures that are not a course session: what a last-minute list is offered. */
export async function tripIdsSuitedToADeal(
  db: DbExecutor,
  shopId: string,
  tripIds: string[],
): Promise<Set<string>> {
  if (tripIds.length === 0) return new Set();
  const rows = await db
    .select({ id: trips.id })
    .from(trips)
    .where(
      and(
        eq(trips.shopId, shopId),
        inArray(trips.id, tripIds),
        eq(trips.status, "scheduled"),
        eq(trips.diveMode, "boat"),
        eq(trips.isPrivate, false),
        isNull(trips.courseId),
      ),
    );
  return new Set(rows.map((row) => row.id));
}

/** What a last-minute deal sold. */
export type DealOutcome = { seats: number; seatsCents: number };

/** Net of tax: Stripe's own figure where it reported one, the asked total otherwise. */
export async function lastMinuteDealOutcomes(
  db: DbExecutor,
  shopId: string,
  dealIds: readonly string[],
): Promise<Map<string, DealOutcome>> {
  if (dealIds.length === 0) return new Map();
  const [seatRows, moneyRows] = await queryAll(db, [
    () =>
      db
        .select({
          dealId: checkoutsOfEitherPurpose.dealId,
          seats: countDistinct(checkoutBookingsOfEitherPurpose.bookingId),
        })
        .from(checkoutsOfEitherPurpose)
        .innerJoin(
          checkoutBookingsOfEitherPurpose,
          and(
            eq(checkoutBookingsOfEitherPurpose.checkoutId, checkoutsOfEitherPurpose.id),
            eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
          ),
        )
        .where(
          and(
            eq(checkoutsOfEitherPurpose.shopId, shopId),
            eq(checkoutsOfEitherPurpose.status, "completed"),
            inArray(checkoutsOfEitherPurpose.dealId, [...dealIds]),
          ),
        )
        .groupBy(checkoutsOfEitherPurpose.dealId),
    () =>
      db
        .select({
          dealId: checkoutsOfEitherPurpose.dealId,
          cents:
            sql`coalesce(sum(greatest(coalesce(${checkoutsOfEitherPurpose.settledTotalCents}, ${checkoutsOfEitherPurpose.totalCents}) - coalesce(${checkoutsOfEitherPurpose.taxCents}, 0), 0)), 0)`.mapWith(
              asInteger,
            ),
        })
        .from(checkoutsOfEitherPurpose)
        .where(
          and(
            eq(checkoutsOfEitherPurpose.shopId, shopId),
            eq(checkoutsOfEitherPurpose.status, "completed"),
            inArray(checkoutsOfEitherPurpose.dealId, [...dealIds]),
          ),
        )
        .groupBy(checkoutsOfEitherPurpose.dealId),
  ]);
  const outcomes = new Map<string, DealOutcome>();
  for (const { dealId, seats } of seatRows) {
    if (!dealId) continue; // mutation-ok: the query asks for named deals only
    outcomes.set(dealId, { seats, seatsCents: 0 });
  }
  for (const row of moneyRows) {
    if (!row.dealId) continue;
    const seen = outcomes.get(row.dealId) ?? { seats: 0, seatsCents: 0 };
    outcomes.set(row.dealId, { ...seen, seatsCents: row.cents });
  }
  return outcomes;
}
