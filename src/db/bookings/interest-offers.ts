import {
  and,
  eq,
  exists,
  getViewSelectedFields,
  gt,
  inArray,
  isNotNull,
  isNull,
  not,
  notExists,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { AppDb, DbExecutor } from "@/db/client";
import { issuePersonCourtesyEmailUnsubscribeToken } from "@/db/messages/courtesy-email";
import { sendNotification } from "@/db/messages/notifications";
import {
  canAcceptPayments,
  getShopCurrency,
  getShopStripeAccount,
} from "@/db/money/stripe-accounts";
import { promotionProviderFromEnvironment } from "@/db/money/stripe-providers";
import { recordTripActivity } from "@/db/platform/operations";
import {
  bookings,
  cards,
  courses,
  dateRequestOfferBookings,
  deals,
  type Interest,
  includingRemoved,
  interests,
  people,
  peopleWithRemoved,
  shops,
  trips,
  type tripsWithDeleted,
} from "@/db/schema";
import { getShopById } from "@/db/shop-setup/shops";
import {
  heldSeatCounts,
  seatHeld,
  seatNotCancelled,
  sellableCapacity,
} from "@/db/trips/trips-queries";
import { getTripWithBooked } from "@/db/trips/trips-record-reads";
import { hasVerifiedCertificationAtLeast } from "@/lib/boarding/readiness";
import { offerMailClass } from "@/lib/bookings/interests";
import { diverSeatLimit, seatRefusal } from "@/lib/bookings/participant-types";
import { asLevelCard } from "@/lib/certifications/card-ledger";
import {
  type NotificationDelivery,
  type NotificationProvider,
  publicAppUrl,
  recipientLocale,
} from "@/lib/messages/notifications";
import { generateLastMinutePromoCode, lastMinuteDealDiscount } from "@/lib/money/last-minute-list";
import { minorToMajor } from "@/lib/money/money";
import type { PromotionProvider } from "@/lib/money/payments/promotions";
import { type PromoDiscount, promoDiscountColumns } from "@/lib/money/promo-codes";
import { publicTripPath } from "@/lib/public-site/public-routes";
import { SHOP_FEATURE_COLUMNS } from "@/lib/shop-setup/shop-features";
import { HOUR_MS, nowDate } from "@/lib/time/clock";
import { courseSeatCapacity, courseSession } from "@/lib/training/course-ratios";
import { hasSailed, spotsRemaining } from "@/lib/trips/trips";
import { courseStudentSeatCap, tripAdmissionFor, tripCourseCrewCounts } from "./bookings";
import { listDateInterestsInReach } from "./interest-dates";
import {
  ensureDepartureInterest,
  issueInterestUnsubscribeToken,
  listAnytimeInterestsCovering,
} from "./interests";

/** Offer a seat (ADR 20261017-one-interest-with-a-scope): reserves nothing; the diver books through the ordinary gates. */

/** Anything but `sent` hands staff the composer fallback; `opted_out` and `already_sent` are commercial refusals. */
export type SeatOfferDelivery = "sent" | "fallback" | "opted_out" | "already_sent";

/** How long after its last email a commercial offer may not be emailed again. */
const OFFER_RESEND_WINDOW_MS = 24 * HOUR_MS;

const parentInterest = alias(interests, "parent_interest");
const dateRequestParent = alias(interests, "date_request_parent");

/** The deal the email carries; sent along because the promo row is still `pending` during the blast. */
export type OfferDeal = {
  code: string;
  discount: PromoDiscount;
  currency: string;
  expiresAt: Date;
};

/** The shop-scoped interest, diver, departure and shop facts one offer needs. */
async function getOfferContext(db: AppDb, shopId: string, tripId: string, interestId: string) {
  const [row] = await db
    .select({
      interest: interests,
      parentScope: parentInterest.scope,
      parentClosedAt: parentInterest.closedAt,
      person: peopleWithRemoved,
      trip: getViewSelectedFields(trips),
      shop: shops,
    })
    .from(interests)
    .innerJoin(trips, and(eq(trips.id, interests.tripId), eq(trips.shopId, shopId)))
    .innerJoin(shops, eq(shops.id, shopId))
    .leftJoin(
      parentInterest,
      and(eq(parentInterest.id, interests.parentInterestId), eq(parentInterest.shopId, shopId)),
    )
    .leftJoin(
      includingRemoved(peopleWithRemoved),
      and(eq(peopleWithRemoved.id, interests.personId), eq(peopleWithRemoved.shopId, shopId)),
    )
    .where(
      and(
        eq(interests.id, interestId),
        eq(interests.scope, "departure"),
        eq(interests.shopId, shopId),
        eq(interests.tripId, tripId),
      ),
    )
    .limit(1);
  return row ?? null;
}

type OfferContext = NonNullable<Awaited<ReturnType<typeof getOfferContext>>>;

/** Who started a seat offer, when it was not the wait list itself (`deliverSeatOffer`). */
export type OfferInitiator = "shop" | "suggestion";

/** The Features switch this offer is the send of, or null when a staffer reached out themselves. */
function offerGovernedBy(
  initiatedBy: OfferInitiator | undefined,
  context: OfferContext,
): "waitlist" | "pastDiverInvites" | undefined {
  if (initiatedBy === "suggestion") return "pastDiverInvites";
  if (initiatedBy === "shop") return undefined;
  const waitListAsk =
    context.interest.askedBy === "diver" &&
    (context.parentScope === null || context.parentScope === "departure");
  return waitListAsk ? "waitlist" : undefined;
}

/**
 * Stamp `offeredAt`, then email the offer. What the diver asked for is service mail `seat_offer`
 * (H-20261006-staff-trip-invitation-service, H-20261005-one-interest-table-names), unthrottled and unsubscribe-free.
 * Every other offer is `seat_offer_commercial`: unsubscribe link and footer, never to an opted-out person, composer-only
 * without a person, and at most once per `OFFER_RESEND_WINDOW_MS` via `emailedAt` (`claimOfferSend`, `releaseOfferSend`).
 */
export async function deliverSeatOffer(
  db: AppDb,
  input: {
    shopId: string;
    shopSlug: string;
    tripId: string;
    interestId: string;
    /** The run date this interest waited for, when the nightly roll moved them here. */
    sailedStartsAt?: Date;
    /** The deal this offer carries, when it is the blast of one (`offerSeats`). */
    deal?: OfferDeal;
    /** `"shop"`: a staffer's own outreach, never refused by the wait-list switch; `"suggestion"`: that switch's; absent: the wait list's. */
    initiatedBy?: OfferInitiator;
    now?: Date;
  },
  provider?: NotificationProvider,
): Promise<SeatOfferDelivery> {
  const context = await getOfferContext(db, input.shopId, input.tripId, input.interestId);
  if (!context) return "fallback";
  // The switch this send belongs to, if any, is asked before anything is
  // stamped, and rides on the queued mail so a retry asks it again.
  const governedBy = offerGovernedBy(input.initiatedBy, context);
  if (governedBy && !context.shop[SHOP_FEATURE_COLUMNS[governedBy]]) return "fallback";
  const send = { ...input, governedBy };
  const mailClass = offerMailClass({
    scope: context.interest.scope,
    askedBy: context.interest.askedBy,
    parentScope: context.parentScope,
    carriesDeal: context.interest.promoId !== null,
  });
  if (mailClass === "commercial") {
    const claim = await claimOfferSend(db, input.shopId, input.interestId, input.now);
    if (!claim) return "already_sent";
    return sendClaimedOffer(db, send, context, claim, provider);
  }
  const offeredAt = input.now ?? nowDate();
  const [stamped] = await db
    .update(interests)
    .set({ offeredAt })
    .where(and(eq(interests.id, input.interestId), eq(interests.shopId, input.shopId)))
    .returning({ id: interests.id });
  if (!stamped) return "fallback";
  return (await sendOffer(db, send, context, offeredAt, provider)).delivery;
}

/** What the deal a held offer carried did: sent under a code, or why nothing went. */
type SeatOfferDealOutcome =
  | { ok: true; promoId: string; code: string; recipientCount: number }
  | {
      ok: false;
      reason:
        | "invalid_discount"
        | "trip_unavailable"
        | "trip_full"
        | "not_connected"
        | "no_recipients"
        | "stripe_failed";
    };

export type SeatOffersOutcome = {
  results: { interestId: string; delivery: SeatOfferDelivery }[];
  /** Present only when the offer carried a discount. */
  deal?: SeatOfferDealOutcome;
};

/** The discount a held offer carries: a percent, or a fixed amount in minor units. */
export type SeatOfferDiscount = { percent: number } | { amountCents: number };

/**
 * The held send: one offer per ticked interest, each answering for itself, all shop-scoped. Anytime interests are
 * copied to departure rows, only those clearing `listAnytimeInterestsCovering`. With a discount it is the deal
 * (ADR 20260727-last-minute-fill-promos): fails closed; promo `pending` before Stripe, rows after, mail last.
 */
export async function offerSeats(
  db: AppDb,
  input: {
    shopId: string;
    shopSlug: string;
    tripId: string;
    interestIds: string[];
    discount?: SeatOfferDiscount;
    createdByPersonId?: string;
  },
  provider?: NotificationProvider,
  promotions: PromotionProvider = promotionProviderFromEnvironment(),
): Promise<SeatOffersOutcome> {
  const interestIds = [...new Set(input.interestIds)];
  const tripRow = await getTripWithBooked(db, input.shopId, input.tripId);
  // Read when the held send fires: a departure gone (`hasSailed`), held, cancelled or a rehearsal offers nobody.
  const offerable =
    tripRow !== null &&
    !tripRow.isRehearsal &&
    tripRow.status === "scheduled" &&
    !tripRow.conditionsHold &&
    !hasSailed(tripRow.startsAt, nowDate());
  if (!offerable && !input.discount) {
    return {
      results: interestIds.map((interestId) => ({ interestId, delivery: "fallback" as const })),
    };
  }
  const found =
    tripRow && !tripRow.isRehearsal
      ? await db
          .select()
          .from(interests)
          .where(and(eq(interests.shopId, input.shopId), inArray(interests.id, interestIds)))
      : [];
  const byId = new Map(found.map((interest) => [interest.id, interest]));

  // The anytime interests a bulk offer may reach: dates covering the day, an address,
  // and the below-the-bar filter. Anything else posted is not offered.
  const eligibleAnytime = new Set<string>();
  if (tripRow && found.some((interest) => interest.scope === "anytime")) {
    const covering = await listAnytimeInterestsCovering(db, input.shopId, {
      id: tripRow.id,
      startsAt: tripRow.startsAt,
      course: tripRow.course ?? null,
    });
    for (const { interest } of covering.eligible) eligibleAnytime.add(interest.id);
  }
  // A date interest is offered only while it is open and within reach of this
  // departure's day (`listDateInterestsInReach`, the panel's own read).
  const inReachDate = new Set<string>();
  if (tripRow && found.some((interest) => interest.scope === "date")) {
    for (const row of await listDateInterestsInReach(db, input.shopId, { tripId: tripRow.id })) {
      inReachDate.add(row.id);
    }
  }
  // Nobody already holding a seat on this departure is offered one, whatever id
  // was posted: the panel hides them, and the server does not rely on it.
  const aboard = new Set(tripRow ? await seatedPersonIds(db, input.shopId, tripRow.id) : []);
  const targets = interestIds.filter((id) => {
    const interest = byId.get(id);
    if (!interest || (interest.personId && aboard.has(interest.personId))) return false;
    if (interest.scope === "anytime") return eligibleAnytime.has(id);
    if (interest.scope === "date") return inReachDate.has(id);
    return interest.scope === "departure" && interest.tripId === input.tripId;
  });

  if (!input.discount) {
    return {
      results: await deliverTargets(db, input, interestIds, targets, byId, undefined, provider),
    };
  }

  const refused = (reason: Extract<SeatOfferDealOutcome, { ok: false }>["reason"]) => ({
    results: [],
    deal: { ok: false, reason } as const,
  });
  const discount = lastMinuteDealDiscount({
    discountPercent: "percent" in input.discount ? input.discount.percent : null,
    discountAmountCents: "amountCents" in input.discount ? input.discount.amountCents : null,
  });
  if (!discount) return refused("invalid_discount");
  const [shop, account] = await Promise.all([
    getShopById(db, input.shopId),
    getShopStripeAccount(db, input.shopId),
  ]);
  // A rehearsal is never sold or announced (ADR 20261012-rehearsal-departures).
  if (!shop || !tripRow || !offerable) return refused("trip_unavailable");
  // The code is sold for the seats the trip can actually offer.
  const openSeats = spotsRemaining({ capacity: tripRow.sellableCapacity, booked: tripRow.booked });
  if (openSeats <= 0) return refused("trip_full");
  if (!canAcceptPayments(account)) return refused("not_connected");
  const stripeAccountId = (account as NonNullable<typeof account>).stripeAccountId;
  if (targets.length === 0) return refused("no_recipients");

  const currency = await getShopCurrency(db, input.shopId);
  const code = generateLastMinutePromoCode(
    discount.kind === "percent"
      ? discount.percent
      : Math.round(minorToMajor(discount.amountCents, currency)),
  );
  // Durable evidence before either Stripe call.
  const [pendingRow] = await db
    .insert(deals)
    .values({
      shopId: input.shopId,
      tripId: input.tripId,
      ...promoDiscountColumns(discount),
      code,
      expiresAt: tripRow.startsAt,
      // The cap Stripe is about to be given, kept so the checkout can hold the
      // same cap on the path Stripe cannot see (src/db/money/promo-caps.ts).
      maxRedemptions: openSeats,
      createdByPersonId: input.createdByPersonId,
    })
    .returning();
  if (!pendingRow) throw new Error("offerSeats: promo insert returned no row");

  const stripeResult = await promotions.createTripPromotion({
    stripeAccountId,
    code,
    discount,
    currency,
    expiresAt: tripRow.startsAt,
    maxRedemptions: openSeats,
    idempotencyKey: pendingRow.id,
  });
  if (stripeResult.status !== "created") {
    await db.update(deals).set({ status: "failed" }).where(eq(deals.id, pendingRow.id));
    return refused("stripe_failed");
  }

  const deal: OfferDeal = { code, discount, currency, expiresAt: tripRow.startsAt };
  const results = await deliverTargets(
    db,
    input,
    interestIds,
    targets,
    byId,
    { promoId: pendingRow.id, deal },
    provider,
  );
  const sentCount = results.filter(({ delivery }) => delivery === "sent").length;
  await db
    .update(deals)
    .set({
      status: "active",
      stripeCouponId: stripeResult.stripeCouponId,
      stripePromotionCodeId: stripeResult.stripePromotionCodeId,
      recipientCount: sentCount,
    })
    .where(eq(deals.id, pendingRow.id));
  return {
    results,
    deal: { ok: true, promoId: pendingRow.id, code, recipientCount: sentCount },
  };
}

/** The people holding a seat on this departure that is not cancelled. */
async function seatedPersonIds(db: AppDb, shopId: string, tripId: string): Promise<string[]> {
  const rows = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.tripId, tripId), seatNotCancelled));
  return rows.map((row) => row.personId);
}

/** Write each target's departure row, then send; non-targets answer `fallback` with nothing written. */
async function deliverTargets(
  db: AppDb,
  input: { shopId: string; shopSlug: string; tripId: string; createdByPersonId?: string },
  interestIds: string[],
  targets: string[],
  byId: Map<string, Interest>,
  carried: { promoId: string; deal: OfferDeal } | undefined,
  provider: NotificationProvider | undefined,
): Promise<SeatOffersOutcome["results"]> {
  const targeted = new Set(targets);
  const results: SeatOffersOutcome["results"] = [];
  for (const interestId of interestIds) {
    const source = byId.get(interestId);
    if (!source || !targeted.has(interestId)) {
      results.push({ interestId, delivery: "fallback" });
      continue;
    }
    const row = await departureRowToOffer(db, source, {
      tripId: input.tripId,
      createdByPersonId: input.createdByPersonId,
      promoId: carried?.promoId,
    });
    if (row === "window_taken") {
      results.push({ interestId, delivery: "already_sent" });
      continue;
    }
    if (!row) {
      results.push({ interestId, delivery: "fallback" });
      continue;
    }
    results.push({
      interestId,
      delivery: await deliverSeatOffer(
        db,
        {
          ...input,
          interestId: row,
          // A deal is the shop's own blast; without one, this is the "Who
          // wants in" offer, the wait list's send.
          ...(carried ? { deal: carried.deal, initiatedBy: "shop" as const } : {}),
        },
        provider,
      ),
    });
  }
  return results;
}

/**
 * The departure row an offer goes out on; an anytime interest is copied (one row per person per departure, never
 * re-parented, MAJOR 1). A row inside the 24-hour window is `window_taken` and skipped. Null when unreachable.
 */
async function departureRowToOffer(
  db: AppDb,
  source: Interest,
  input: { tripId: string; createdByPersonId?: string; promoId?: string },
): Promise<string | "window_taken" | null> {
  if (source.scope === "departure") {
    if (
      source.emailedAt &&
      nowDate().getTime() - source.emailedAt.getTime() < OFFER_RESEND_WINDOW_MS
    ) {
      return "window_taken";
    }
    if (input.promoId) {
      await db
        .update(interests)
        .set({ promoId: input.promoId })
        .where(and(eq(interests.id, source.id), eq(interests.shopId, source.shopId)));
    }
    return source.id;
  }
  if (source.scope === "anytime" && !source.personId) return null;
  if (source.scope !== "anytime" && source.scope !== "date") return null;

  // The row this interest already has on the trip: a person's one row, else the
  // copy of this very interest (a date interest attached from the schedule builder).
  const find = () =>
    db
      .select()
      .from(interests)
      .where(
        and(
          eq(interests.scope, "departure"),
          eq(interests.shopId, source.shopId),
          eq(interests.tripId, input.tripId),
          source.personId
            ? or(eq(interests.personId, source.personId), eq(interests.parentInterestId, source.id))
            : eq(interests.parentInterestId, source.id),
        ),
      )
      .limit(1);
  // A date interest is a diver's own ask (the offer is the reply to it); an
  // anytime interest is outreach. A date interest with no person keeps its snapshot.
  const fromDate = source.scope === "date";
  const [inserted] = await db
    .insert(interests)
    .values({
      shopId: source.shopId,
      scope: "departure",
      askedBy: fromDate ? "diver" : "shop",
      tripId: input.tripId,
      personId: source.personId,
      ...(fromDate && !source.personId
        ? { name: source.name, email: source.email, phone: source.phone }
        : {}),
      parentInterestId: source.id,
      createdByPersonId: input.createdByPersonId,
      partySize: fromDate ? Math.min(20, Math.max(1, source.partySize ?? 1)) : 1,
      ...(fromDate ? { askedAt: source.askedAt } : {}),
      promoId: input.promoId,
    })
    .onConflictDoNothing()
    .returning({ id: interests.id });
  if (inserted) return inserted.id;
  const [existing] = await find();
  if (!existing) return null;
  if (
    existing.emailedAt &&
    nowDate().getTime() - existing.emailedAt.getTime() < OFFER_RESEND_WINDOW_MS
  ) {
    return "window_taken";
  }
  if (input.promoId) {
    await db
      .update(interests)
      .set({ promoId: input.promoId })
      .where(and(eq(interests.id, existing.id), eq(interests.shopId, source.shopId)));
  }
  return existing.id;
}

/** Send under the claim, given back when the mail does not go; a retryable failure keeps it (the retry still sends). */
async function sendClaimedOffer(
  db: AppDb,
  input: {
    shopId: string;
    shopSlug: string;
    interestId: string;
    sailedStartsAt?: Date;
    deal?: OfferDeal;
    governedBy?: "waitlist" | "pastDiverInvites";
  },
  context: OfferContext,
  claim: OfferSendClaim,
  provider: NotificationProvider | undefined,
): Promise<SeatOfferDelivery> {
  let send: OfferSend = { delivery: "fallback", queued: false };
  try {
    send = await sendOffer(db, input, context, claim.at, provider);
  } finally {
    if (send.delivery !== "sent" && !send.queued) {
      await releaseOfferSend(db, input.shopId, input.interestId, claim);
    }
  }
  return send.delivery;
}

/** The send's answer, and whether its mail is queued to go later. */
type OfferSend = { delivery: SeatOfferDelivery; queued: boolean };

/** The send itself, once the stamp (and for a commercial offer, the claim) is written. */
async function sendOffer(
  db: AppDb,
  input: {
    shopId: string;
    shopSlug: string;
    sailedStartsAt?: Date;
    deal?: OfferDeal;
    governedBy?: "waitlist" | "pastDiverInvites";
  },
  context: OfferContext,
  offeredAt: Date,
  provider: NotificationProvider | undefined,
): Promise<OfferSend> {
  const origin = publicAppUrl();
  const { interest, person, trip, shop } = context;
  const to = person?.email ?? interest.email;
  // A record deleted since the interest was made is not somebody to sell a seat to
  // (`findCourtesyEmailRecipientByAddress` is blind to them too).
  if (!to || !origin || person?.deletedAt) return { delivery: "fallback", queued: false };
  const shared = {
    interestId: interest.id,
    shopId: input.shopId,
    to,
    locale: recipientLocale(person?.locale, shop.defaultLocale),
    diverName: person?.fullName ?? interest.name ?? "Diver",
    shopName: shop.name,
    tripTitle: trip.title,
    ...(trip.courseId ? { courseSession: true } : {}),
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    timezone: shop.timezone,
    bookingUrl: new URL(publicTripPath(input.shopSlug, trip.id), `${origin}/`).toString(),
    offeredAt,
    ...(input.governedBy ? { governedBy: input.governedBy } : {}),
  };
  const mailClass = offerMailClass({
    scope: interest.scope,
    askedBy: interest.askedBy,
    parentScope: context.parentScope,
    carriesDeal: interest.promoId !== null,
  });
  if (mailClass === "service") {
    return sendOf(
      await sendNotification(
        db,
        {
          ...shared,
          kind: "seat_offer",
          answers: context.parentScope === "date" ? "date_request" : "wait_list",
          partySize: interest.partySize ?? undefined,
        },
        provider,
      ),
    );
  }
  if (!person) return { delivery: "fallback", queued: false };
  // Before anything about the send itself: a diver who opted out is
  // `opted_out` whether or not this deployment could have emailed them.
  if (person.courtesyEmailOptOutAt) return { delivery: "opted_out", queued: false };
  // An offer the last-minute list made stops once the diver leaves the list (MAJOR 1; `courtesyRecipientOptedOut`).
  const fromList = interest.parentInterestId !== null && context.parentScope === "anytime";
  if (fromList && context.parentClosedAt) return { delivery: "opted_out", queued: false };
  // A list-made offer carries the list's unsubscribe; others carry the person's courtesy opt-out.
  const unsubscribeToken =
    fromList && interest.parentInterestId
      ? await issueInterestUnsubscribeToken(db, {
          shopId: input.shopId,
          interestId: interest.parentInterestId,
        })
      : await issuePersonCourtesyEmailUnsubscribeToken(db, {
          shopId: input.shopId,
          personId: person.id,
        });
  // A course session's offer carries the course's prerequisite note, so it never
  // implies the diver already qualifies (dive-domain review N3).
  const [course] = trip.courseId
    ? await db
        .select({ prerequisiteNote: courses.prerequisiteNote })
        .from(courses)
        .where(and(eq(courses.id, trip.courseId), eq(courses.shopId, input.shopId)))
        .limit(1)
    : [];
  const prerequisiteNote = course?.prerequisiteNote?.trim().slice(0, 2_000) || undefined;
  const delivery = await sendNotification(
    db,
    {
      ...shared,
      kind: "seat_offer_commercial",
      askedBy: interest.askedBy,
      unsubscribeUrl: new URL(`/unsubscribe/${unsubscribeToken}`, `${origin}/`).toString(),
      partySize: interest.partySize ?? undefined,
      ...(input.sailedStartsAt ? { sailedStartsAt: input.sailedStartsAt } : {}),
      prerequisiteNote,
      ...(input.deal
        ? {
            code: input.deal.code,
            expiresAt: input.deal.expiresAt,
            ...(input.deal.discount.kind === "percent"
              ? { discountPercent: input.deal.discount.percent }
              : {
                  discountAmountCents: input.deal.discount.amountCents,
                  currency: input.deal.currency,
                }),
          }
        : {}),
    },
    provider,
  ).catch(() => ({ status: "failed" as const, retryable: false }));
  return sendOf(delivery);
}

/** A delivery read as a send: a retryable failure is on the retry queue (`sendNotification`). */
function sendOf(delivery: NotificationDelivery): OfferSend {
  if (delivery.status === "sent") return { delivery: "sent", queued: false };
  return {
    delivery: "fallback",
    queued: delivery.status === "failed" && delivery.retryable === true,
  };
}

/** A commercial offer's taken send: the mark it wrote, and the one it replaced. */
type OfferSendClaim = { at: Date; previous: Date | null };

/** Lock, read and mark the window in one transaction, so concurrent submits send once. */
async function claimOfferSend(
  db: AppDb,
  shopId: string,
  interestId: string,
  at?: Date,
): Promise<OfferSendClaim | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ emailedAt: interests.emailedAt })
      .from(interests)
      .where(
        and(
          eq(interests.id, interestId),
          eq(interests.shopId, shopId),
          eq(interests.scope, "departure"),
        ),
      )
      .limit(1)
      .for("update");
    if (!row) return null;
    const now = at ?? nowDate();
    if (row.emailedAt && now.getTime() - row.emailedAt.getTime() < OFFER_RESEND_WINDOW_MS) {
      return null;
    }
    await tx
      .update(interests)
      .set({ emailedAt: now, offeredAt: now })
      .where(and(eq(interests.id, interestId), eq(interests.shopId, shopId)));
    return { at: now, previous: row.emailedAt };
  });
}

/** Give the claim back to the last email that went, while the mark is still this claim's; `offeredAt` stays. */
async function releaseOfferSend(
  db: AppDb,
  shopId: string,
  interestId: string,
  claim: OfferSendClaim,
) {
  await db
    .update(interests)
    .set({ emailedAt: claim.previous })
    .where(
      and(
        eq(interests.id, interestId),
        eq(interests.shopId, shopId),
        eq(interests.emailedAt, claim.at),
      ),
    );
}

const listParent = alias(interests, "list_parent");

/** A deal row the last-minute list made: shop-asked, copied from an anytime interest. */
function madeByTheList(db: AppDb): SQL {
  return sql`${and(
    eq(interests.askedBy, "shop"),
    exists(
      db
        .select({ id: listParent.id })
        .from(listParent)
        .where(and(eq(listParent.id, interests.parentInterestId), eq(listParent.scope, "anytime"))),
    ),
  )}`;
}

/**
 * Offers this departure can honor now, measured as a sale is; outstanding offers hold their party's seats
 * (person-less date offers lapse after 48 hours). Deal rows the last-minute list made do not count (ADR
 * 20261017-one-interest-with-a-scope, R2). Advice, never a gate.
 */
export async function invitableSeats(
  db: AppDb,
  trip: typeof tripsWithDeleted.$inferSelect,
): Promise<number> {
  const anonymousOfferCutoff = new Date(nowDate().getTime() - 48 * HOUR_MS);
  const linkedSeats = db
    .select({ seats: sql<number>`count(*)::int` })
    .from(dateRequestOfferBookings)
    .innerJoin(
      bookings,
      and(
        eq(bookings.id, dateRequestOfferBookings.bookingId),
        eq(bookings.shopId, dateRequestOfferBookings.shopId),
        eq(bookings.tripId, interests.tripId),
        seatHeld,
      ),
    )
    .where(
      and(
        eq(dateRequestOfferBookings.shopId, interests.shopId),
        eq(dateRequestOfferBookings.interestId, interests.id),
      ),
    );
  const held = await heldSeatCounts(db, trip.shopId, trip.id);
  let room = (await sellableCapacity(db, trip)) - held.aboard;
  const diverLimit = diverSeatLimit(trip);
  if (diverLimit !== null) room = Math.min(room, diverLimit - held.divers);
  // The students, its divers: a priced rider is a passenger.
  const ratioCap = await courseStudentSeatCap(db, trip);
  if (ratioCap !== null) room = Math.min(room, ratioCap - held.divers);
  const [outstanding] = await db
    .select({
      offered: sql<number>`coalesce(sum(greatest(coalesce(${interests.partySize}, 0) - (${linkedSeats}), 0)), 0)::int`,
    })
    .from(interests)
    .where(
      and(
        eq(interests.scope, "departure"),
        eq(interests.shopId, trip.shopId),
        eq(interests.tripId, trip.id),
        isNotNull(interests.offeredAt),
        or(isNotNull(interests.personId), gt(interests.offeredAt, anonymousOfferCutoff)),
        or(isNull(interests.promoId), not(madeByTheList(db))),
        or(
          // Linked bookings subtract only seats taken; the rest of the party's hold stays.
          exists(
            db
              .select({ id: dateRequestParent.id })
              .from(dateRequestParent)
              .where(
                and(
                  eq(dateRequestParent.id, interests.parentInterestId),
                  eq(dateRequestParent.shopId, interests.shopId),
                  eq(dateRequestParent.scope, "date"),
                ),
              ),
          ),
          notExists(
            db
              .select({ id: bookings.id })
              .from(bookings)
              .where(
                and(
                  eq(bookings.tripId, trip.id),
                  eq(bookings.personId, interests.personId),
                  seatHeld,
                ),
              ),
          ),
        ),
      ),
    );
  return Math.max(0, room - (outstanding?.offered ?? 0));
}

/**
 * Could this diver book this departure from a link now (dive-domain review layer 8, F1)? The booking transaction's
 * refusals without its locks, against the scheduled time; a live booking row refuses, a reactivatable one does not.
 */
export async function departureOpenToDiver(
  db: DbExecutor,
  input: { shopId: string; tripId: string; personId: string; now?: Date },
): Promise<boolean> {
  const now = input.now ?? nowDate();
  const [trip] = await db
    .select()
    .from(trips)
    .where(
      and(
        eq(trips.id, input.tripId),
        eq(trips.shopId, input.shopId),
        eq(trips.status, "scheduled"),
        eq(trips.isPrivate, false),
        gt(trips.startsAt, now),
      ),
    )
    .limit(1);
  if (!trip || trip.conditionsHold) return false;

  const [row] = await db
    .select({ id: bookings.id })
    .from(bookings)
    .where(
      and(
        eq(bookings.shopId, input.shopId),
        eq(bookings.tripId, trip.id),
        eq(bookings.personId, input.personId),
        // A cancelled row, or a no-show on a departure still ahead, can be
        // booked again (`rowCanBeReactivated`); the departure is future here.
        notInArray(bookings.status, ["cancelled", "no_show"]),
      ),
    )
    .limit(1);
  if (row) return false;

  const held = await heldSeatCounts(db, input.shopId, trip.id);
  if (seatRefusal("diver", { ...trip, capacity: await sellableCapacity(db, trip) }, held)) {
    return false;
  }

  if (trip.courseId) {
    const [course] = await db
      .select()
      .from(courses)
      .where(and(eq(courses.id, trip.courseId), eq(courses.shopId, input.shopId)))
      .limit(1);
    if (!course) return false;
    const { instructorCount, assistantCount } = await tripCourseCrewCounts(db, input);
    if (instructorCount === 0) return false;
    const seatCap = courseSeatCapacity(
      courseSession(course, trip.diveMode),
      instructorCount,
      assistantCount,
    );
    // The students, its divers: a priced rider is a passenger.
    if (seatCap !== null && held.divers >= seatCap) return false;
    if (course.minimumCertificationLevel) {
      const levelCards = await db
        .select()
        .from(cards)
        .where(
          and(
            eq(cards.kind, "level"),
            eq(cards.shopId, input.shopId),
            eq(cards.personId, input.personId),
            isNull(cards.deletedAt),
          ),
        )
        .then((rows) => rows.map(asLevelCard));
      if (!hasVerifiedCertificationAtLeast(levelCards, course.minimumCertificationLevel)) {
        return false;
      }
    }
  }

  const admission = await tripAdmissionFor(db, {
    shopId: input.shopId,
    trip,
    person: { id: input.personId },
    identityUnconfirmed: false,
  });
  return admission.admitted;
}

/**
 * "Email them this date" from the no-show panel: email only, since no per-channel marketing consent exists (do not
 * route via `courtesy.ts`). Immediate (ADR 20260906-before-you-ask), through `deliverSeatOffer` and its 24-hour claim;
 * `departure_offered` is trailed only when sent. `unavailable` when there is nothing to offer.
 */
export async function offerDepartureToDiver(
  db: AppDb,
  input: {
    shopId: string;
    shopSlug: string;
    tripId: string;
    personId: string;
    createdByPersonId: string;
  },
  provider?: NotificationProvider,
): Promise<SeatOfferDelivery | "unavailable"> {
  if (!(await departureOpenToDiver(db, input))) return "unavailable";
  const interest = await ensureDepartureInterest(db, input);
  if (!interest) return "unavailable";
  const delivery = await deliverSeatOffer(
    db,
    {
      shopId: input.shopId,
      shopSlug: input.shopSlug,
      tripId: input.tripId,
      interestId: interest.interestId,
      initiatedBy: "shop",
    },
    provider,
  );
  if (delivery === "sent") {
    const [diver] = await db
      .select({ fullName: people.fullName })
      .from(people)
      .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
      .limit(1);
    await recordTripActivity(db, {
      shopId: input.shopId,
      tripId: input.tripId,
      actorPersonId: input.createdByPersonId,
      subjectPersonId: input.personId,
      entry: { code: "departure_offered", diver: diver?.fullName ?? "" },
    });
  }
  return delivery;
}
