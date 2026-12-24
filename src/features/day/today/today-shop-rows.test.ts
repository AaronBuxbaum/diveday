import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBookingParty } from "@/db/bookings/bookings";
import { setDateInterestOutcome } from "@/db/bookings/interests";
import type { AppDb } from "@/db/client";
import { markInboundAnswered, recordInboundMessage } from "@/db/messages/inbound-messages";
import { startPaymentOperation } from "@/db/money/payment-operations";
import { applyStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { queueMediaDeletion, resolveMediaDeletion } from "@/db/platform/media-deletions";
import { startIncidentReport } from "@/db/safety/incident-reports";
import {
  inboundMessages,
  incidentReports,
  interests,
  orders,
  peopleWithRemoved,
  shops,
  tripAssignments,
  tripReviews,
} from "@/db/schema";
import { getTripRoster, listStaff, setTripStatus } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { submitTripReview } from "@/features/after-the-dive/reviews/store";
import { shopClock } from "@/features/day/shop-clock";
import { recordStripeDispute } from "@/features/money/payment-disputes";
import { staffTranslator } from "@/i18n/staff-messages";
import { unansweredMessagesSubjectText } from "@/i18n/today-office-labels";
import { nowDate, nowMs } from "@/lib/time/clock";
import { formatShortDate } from "@/lib/time/format";
import { dbNowPlus, fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import type { TodayAction } from "./today";
import { unfilteredToday } from "./today.test-support";
import { getTodayWork } from "./today-reader";
import { rowsContext } from "./today-rows-test-fixtures";
import { pushShopRows } from "./today-shop-rows";

const quiet = {
  opsAlerts: null,
  reviewsAwaiting: { count: 0, onlyId: null },
  unanswered: 0,
  openDateRequests: 0,
  openOrders: new Map(),
  unfiledIncidentDrafts: [],
};

function rows(wave: Record<string, unknown>): TodayAction[] {
  const actions: TodayAction[] = [];
  pushShopRows(actions, rowsContext({ ...quiet, ...wave }));
  return actions;
}

describe("pushShopRows", () => {
  it("adds nothing for a shop with nothing waiting", () => {
    expect(rows({})).toEqual([]);
  });

  it("sends one review straight to its own anchor, and several to the list", () => {
    const [one] = rows({ reviewsAwaiting: { count: 1, onlyId: "r1" } });
    expect(one).toMatchObject({ kind: "reviews_pending", urgency: "later", dueAt: null });
    expect(one?.href).toBe("/shop/blue-mantis/reviews#review-r1");
    const [several] = rows({ reviewsAwaiting: { count: 3, onlyId: null } });
    expect(several?.href).toBe("/shop/blue-mantis/reviews");
  });

  it("names an unfiled incident report: how many, who started the oldest, and when", () => {
    const t = staffTranslator("en-US");
    // NOW is Tuesday 9:30 AM in Key Largo; the draft was started Saturday.
    const draft = {
      id: "r-1",
      tripId: "trip-1",
      createdAt: new Date("2026-07-18T19:00:00Z"),
      createdByName: "Sal Rivera",
    };
    const [one] = rows({ unfiledIncidentDrafts: [draft] });
    expect(one).toMatchObject({
      kind: "incident_report_unfiled",
      urgency: "now",
      subject: t("today.incidentReportUnfiled.subject", {
        count: 1,
        day: "weekday",
        when: "Saturday",
        name: "Sal Rivera",
      }),
      detail: "",
      href: "/shop/blue-mantis/trips/trip-1/incidents/r-1",
      dueAt: null,
    });
    // Several are still one line, opening the oldest, which the line names.
    const several = rows({
      unfiledIncidentDrafts: [
        { ...draft, createdAt: new Date("2026-07-02T15:00:00Z") },
        { ...draft, id: "r-2", createdAt: new Date("2026-07-21T12:00:00Z"), createdByName: "Kai" },
      ],
    });
    expect(several).toHaveLength(1);
    // The date is the shop's short date, whatever spacing ICU puts in it.
    expect(several[0]?.subject).toBe(
      t("today.incidentReportUnfiled.subject", {
        count: 2,
        day: "date",
        when: formatShortDate(new Date("2026-07-02T15:00:00Z"), "en-US", "America/New_York"),
        name: "Sal Rivera",
      }),
    );
    expect(several[0]?.href).toBe("/shop/blue-mantis/trips/trip-1/incidents/r-1");
  });

  it("says today and yesterday in words, in the shop's own zone and language", () => {
    const t = staffTranslator("en-US");
    const es = staffTranslator("es-ES");
    const draft = { id: "r-1", tripId: "trip-1", createdByName: "Sal Rivera" };
    // 1 AM UTC Tuesday is still Monday evening in Key Largo.
    const [yesterday] = rows({
      unfiledIncidentDrafts: [{ ...draft, createdAt: new Date("2026-07-21T01:00:00Z") }],
    });
    expect(yesterday?.subject).toBe(
      t("today.incidentReportUnfiled.subject", {
        count: 1,
        day: "relative",
        when: "yesterday",
        name: "Sal Rivera",
      }),
    );
    const actions: TodayAction[] = [];
    pushShopRows(
      actions,
      rowsContext(
        {
          ...quiet,
          unfiledIncidentDrafts: [{ ...draft, createdAt: new Date("2026-07-21T12:00:00Z") }],
        },
        { locale: "es-ES", t: es },
      ),
    );
    expect(actions[0]?.subject).toBe(
      es("today.incidentReportUnfiled.subject", {
        count: 1,
        day: "relative",
        when: "hoy",
        name: "Sal Rivera",
      }),
    );
  });

  it.each([
    ["a checkout", null],
    ["an order", "order-1"],
  ])(
    "sends Stripe money held for a canceled seat on %s to where it is settled",
    (_source, orderId) => {
      const intent = {
        id: "hold-1",
        kind: "refund",
        startedAt: new Date("2026-12-19T15:00:00Z"),
        amountCents: 12_500,
        orderId,
      };
      const [row] = rows({
        opsAlerts: [
          [
            {
              intent,
              tripId: "trip-1",
              tripTitle: "Night Dive",
              personName: "Rosa Diaz",
              paidAfterCancel: { amountCents: 12_500, currency: "usd" },
              canMarkHandled: true,
            },
          ],
          [],
          { shopCancellation: [], owedAfterCancel: [] },
          [],
          null,
        ],
      });
      expect(row).toMatchObject({
        id: "stuck-payment-op:hold-1",
        kind: "stuck_payment_operation",
        subject: "Rosa Diaz",
        context: "Night Dive",
        href: "/shop/blue-mantis/orders#payment-operations",
      });
      expect(row?.detail).toMatch(
        /^\$125\.00 is held for a canceled seat, paid on .+\. Refund it or move it to another seat\.$/,
      );
    },
  );

  it("raises one inbox row however many divers wrote back", () => {
    const inbox = rows({ unanswered: 4 });
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      kind: "unanswered_messages",
      href: "/shop/blue-mantis/inbox",
    });
  });

  // One unanswered count on Today, date requests included.
  it("counts open date requests into the same row, opening Requests when no message waits", () => {
    const [onlyRequests] = rows({ openDateRequests: 2 });
    expect(onlyRequests).toMatchObject({
      kind: "unanswered_messages",
      subject: "2 date requests are waiting on an answer.",
      actionLabel: "Open requests",
      href: "/shop/blue-mantis/requests",
    });
    const both = rows({ unanswered: 3, openDateRequests: 1 });
    expect(both).toHaveLength(1);
    expect(both[0]).toMatchObject({
      subject: "3 messages and 1 date request are waiting on an answer.",
      actionLabel: "Open inbox",
      href: "/shop/blue-mantis/inbox",
    });
  });
});

/** One database for the file, one transaction per test (`fileScopedShopContext`, src/test/db.ts). */
const ctx = fileScopedShopContext();

describe("ops alerts on the queue (task 157)", () => {
  it("surfaces a stuck payment operation as an urgency: now row, only when the caller opts in", async () => {
    const { db, shop } = ctx;
    const intent = await startPaymentOperation(db, { shopId: shop.id, kind: "invoice" });
    const deletion = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "dive_site_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/example/projection.jpg",
    });
    if (!deletion) throw new Error("managed deletion missing");
    await resolveMediaDeletion(db, deletion.id, { status: "failed", error: "network error" });
    // No wall-clock trickery needed on the write side: reading the queue from
    // ten minutes in the *database's* future is what makes the just-started
    // intent read as stuck (same trick the stuck-payment read's own
    // tests use; `started_at` is a `defaultNow()` column, so Postgres' clock
    // is the one that has to move — see `dbNow` in src/test/db.ts).
    const future = await dbNowPlus(db, 10 * 60 * 1000);
    const t = staffTranslator("en-US");

    const withoutFlag = await getTodayWork(db, {
      shopId: shop.id,
      shopSlug: shop.slug,
      clock: shopClock(shop, future),
      personId: undefined,
      t,
      locale: "en-US",
    });
    expect(
      withoutFlag.actions.find((a) => a.id === `stuck-payment-op:${intent.id}`),
    ).toBeUndefined();

    const withFlag = await getTodayWork(db, {
      shopId: shop.id,
      shopSlug: shop.slug,
      clock: shopClock(shop, future),
      personId: undefined,
      t,
      locale: "en-US",
      includeOpsAlerts: true,
    });
    expect(withFlag.actions.some((a) => a.id === `media-deletion:${deletion.id}`)).toBe(true);
    expect(withFlag.actionsWithoutOpsAlerts).toEqual(withoutFlag.actions);
    const row = withFlag.actions.find((a) => a.id === `stuck-payment-op:${intent.id}`);
    expect(row).toBeDefined();
    expect(row?.kind).toBe("stuck_payment_operation");
    // Forced "now" regardless of any departure — there isn't one — but still
    // undated, so it never jumps ahead of a real diver blocker within that band.
    expect(row?.urgency).toBe("now");
    expect(row?.dueAt).toBeNull();
    // Orders, not Reports: an intent with no trip on it can only be
    // reconciled from the panel that carries its Stripe id, and that panel
    // moved to the Orders index when the monthly report became only a report.
    expect(row?.href).toBe(`/shop/${shop.slug}/orders#payment-operations`);
  });

  it("surfaces a failed photo-deletion retry as an urgency: now row, only when the caller opts in", async () => {
    const { db, shop } = ctx;
    const attempt = await queueMediaDeletion(db, {
      shopId: shop.id,
      kind: "recap_photo",
      url: "https://diveday-media.s3.us-east-1.amazonaws.com/example/photo.jpg",
    });
    if (!attempt) throw new Error("expected a managed blob URL to queue");
    await resolveMediaDeletion(db, attempt.id, { status: "failed", error: "network error" });
    const t = staffTranslator("en-US");

    const withoutFlag = await getTodayWork(db, unfilteredToday(shop));
    expect(
      withoutFlag.actions.find((a) => a.id === `media-deletion:${attempt.id}`),
    ).toBeUndefined();

    const withFlag = await getTodayWork(db, {
      shopId: shop.id,
      shopSlug: shop.slug,
      clock: shopClock(shop),
      personId: undefined,
      t,
      locale: "en-US",
      includeOpsAlerts: true,
    });
    const row = withFlag.actions.find((a) => a.id === `media-deletion:${attempt.id}`);
    expect(row).toBeDefined();
    expect(row?.kind).toBe("failed_photo_deletion");
    expect(row?.urgency).toBe("now");
    expect(row?.dueAt).toBeNull();
    // The retry button for a stuck deletion lives in Settings' "Data &
    // integrations" group now, so the row lands on that group's anchor.
    expect(row?.href).toBe(`/shop/${shop.slug}/settings#data`);
  });

  it("mirrors money owed for a canceled departure, once it has sat for a day", async () => {
    // The panel on the Orders index owns this queue; Today mirrors it, the
    // same arrangement the two rows above use
    // (ADR 20260813-shop-cancellation-refunds-itself).
    const { db, shop } = ctx;
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const reef = trips.find((trip) => trip.title.startsWith("Two-Tank Reef — Molasses"));
    if (!reef) throw new Error("demo reef trip missing");
    const [seat] = await getTripRoster(db, shop.id, reef.id);
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seat.booking.id,
      status: "paid",
      currency: "usd",
      amountCents: 18_000,
    });
    await setTripStatus(db, { shopId: shop.id, tripId: reef.id, status: "cancelled" });
    const t = staffTranslator("en-US");
    // By kind, not by `owed-refund:<booking>`: a cancelled departure that
    // owes more than one seat collapses to a single `owed-refunds:<trip>`
    // row (`collapseOwedRefunds`), and which of the two this fixture
    // produces depends on how many seats the seeded boat had paid for.
    const owedRow = (work: Awaited<ReturnType<typeof getTodayWork>>) =>
      work.actions.find((a) => a.kind === "owed_refund");

    // Money that only just changed hands is on the panel but not yet in the
    // queue — Today waits a day so a seat settled minutes before the sweep
    // does not arrive in the same breath it was taken.
    const sameDay = await getTodayWork(db, {
      shopId: shop.id,
      shopSlug: shop.slug,
      clock: shopClock(shop),
      personId: undefined,
      t,
      locale: "en-US",
      includeOpsAlerts: true,
    });
    expect(owedRow(sameDay)).toBeUndefined();

    // A day later it is in the queue.
    const tomorrow = new Date(nowMs() + 25 * 60 * 60 * 1000);
    const withFlag = await getTodayWork(db, {
      shopId: shop.id,
      shopSlug: shop.slug,
      clock: shopClock(shop, tomorrow),
      personId: undefined,
      t,
      locale: "en-US",
      includeOpsAlerts: true,
    });
    const row = owedRow(withFlag);
    expect(row).toBeDefined();
    expect(row?.urgency).toBe("now");
    expect(row?.dueAt).toBeNull();
    // The person waiting is named either way — this is the one
    // platform-health row with somebody on the other end of it. A lone owed
    // seat makes them the subject; a departure owing several names all of
    // them in the sentence.
    expect(`${row?.subject} ${row?.detail}`).toContain(seat.person.fullName);
    // The Guests tab is both where the seat is and where staff mark it
    // refunded once the cash is back in a hand.
    expect(row?.href).toBe(`/shop/${shop.slug}/trips/${reef.id}`);

    // And it is opt-in like every other ops alert.
    const withoutFlag = await getTodayWork(db, unfilteredToday(shop, tomorrow));
    expect(owedRow(withoutFlag)).toBeUndefined();
  });

  it("shows an undecided card dispute with its amount and deadline, and clears it once decided", async () => {
    // ADR 20261009-stripe-reversals-reach-diveday.
    const { db, shop } = ctx;
    const [customer] = await db
      .select()
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, shop.id))
      .orderBy(peopleWithRemoved.fullName, peopleWithRemoved.id)
      .limit(1);
    if (!customer) throw new Error("seeded person missing");
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: customer.id,
        createdByPersonId: customer.id,
        status: "paid",
        paidAt: nowDate(),
        currency: "usd",
        totalCents: 24_000,
        amountPaidCents: 24_000,
        stripeAccountId: "acct_today_dispute",
        stripeCustomerId: "cus_today",
        stripeInvoiceId: "in_today_dispute",
        stripePaymentIntentId: "pi_today_dispute",
      })
      .returning();
    if (!order) throw new Error("order insert failed");
    const opened = nowDate();
    const dispute = (eventType: string, status: string, occurredAt: Date) =>
      recordStripeDispute(db, {
        stripeAccountId: "acct_today_dispute",
        eventType,
        occurredAt,
        dispute: {
          id: "dp_today",
          paymentIntentId: "pi_today_dispute",
          amountCents: 24_000,
          currency: "usd",
          reason: "fraudulent",
          status,
          evidenceDueBy: new Date(Date.UTC(2031, 0, 15, 23, 59)),
          createdAt: opened,
        },
      });
    expect((await dispute("charge.dispute.created", "needs_response", opened)).status).toBe(
      "recorded",
    );
    const t = staffTranslator("en-US");
    const work = () =>
      getTodayWork(db, {
        shopId: shop.id,
        shopSlug: shop.slug,
        clock: shopClock(shop),
        personId: undefined,
        t,
        locale: "en-US",
        includeOpsAlerts: true,
      });

    const row = (await work()).actions.find((a) => a.kind === "payment_dispute");
    expect(row?.subject).toBe(customer.fullName);
    expect(row?.detail).toContain("$240.00");
    expect(row?.detail).toContain("Jan");
    expect(row?.urgency).toBe("now");
    expect(row?.href).toBe(`/shop/${shop.slug}/orders/${order.id}`);

    await dispute("charge.dispute.closed", "won", new Date(opened.getTime() + 60_000));
    expect((await work()).actions.find((a) => a.kind === "payment_dispute")).toBeUndefined();
  });

  it("tells owners and managers that Stripe turned card payments off, until it turns them on", async () => {
    const { db, shop } = ctx;
    await upsertShopStripeAccount(db, shop.id, "acct_today_restricted");
    const flags = { payoutsEnabled: true, detailsSubmitted: true };
    await applyStripeAccountStatus(db, "acct_today_restricted", { ...flags, chargesEnabled: true });
    const t = staffTranslator("en-US");
    const work = () =>
      getTodayWork(db, {
        shopId: shop.id,
        shopSlug: shop.slug,
        clock: shopClock(shop),
        personId: undefined,
        t,
        locale: "en-US",
        includeOpsAlerts: true,
      });
    expect((await work()).actions.find((a) => a.kind === "payments_restricted")).toBeUndefined();

    await applyStripeAccountStatus(db, "acct_today_restricted", {
      ...flags,
      chargesEnabled: false,
    });
    const row = (await work()).actions.find((a) => a.kind === "payments_restricted");
    expect(row).toMatchObject({
      subject: "Card payments are off",
      urgency: "now",
      href: `/shop/${shop.slug}/settings#money`,
    });
    expect(row?.detail).toContain("Divers pay at the shop");

    await applyStripeAccountStatus(db, "acct_today_restricted", { ...flags, chargesEnabled: true });
    expect((await work()).actions.find((a) => a.kind === "payments_restricted")).toBeUndefined();
  });

  it("is tenant-safe: another shop's queue never surfaces this shop's ops alerts", async () => {
    const { db, shop } = ctx;
    const intent = await startPaymentOperation(db, { shopId: shop.id, kind: "invoice" });
    const future = await dbNowPlus(db, 10 * 60 * 1000);

    const otherShopId = "00000000-0000-4000-8000-000000000000";
    const otherWork = await getTodayWork(db, {
      shopId: otherShopId,
      shopSlug: "other-shop",
      clock: shopClock(shop, future),
      personId: undefined,
      t: staffTranslator("en-US"),
      locale: "en-US",
      includeOpsAlerts: true,
    });
    expect(otherWork.actions.find((a) => a.id === `stuck-payment-op:${intent.id}`)).toBeUndefined();
  });
});

describe("reviews waiting on moderation (one row, and where it lands)", () => {
  /**
   * Seats `names` on the demo reef trip and leaves each of them a review
   * carrying words — words are what holds a review for staff to read
   * (`submitTripReview`), so this is the queue row's own premise.
   */
  async function shopWithReviewsWaiting(names: readonly string[]) {
    const { db, shop } = ctx;
    const reviewIds: string[] = [];
    if (names.length === 0) return { db, shop, reviewIds };
    const trips = await upcomingTripsWithCounts(db, shop.id);
    const reef = trips.find(
      (trip) =>
        trip.title.startsWith("Two-Tank Reef — Molasses") &&
        trip.capacity - trip.booked >= names.length,
    );
    if (!reef) throw new Error("demo reef trip missing");
    const party = await createBookingParty(
      db,
      names.map((fullName, index) => ({
        actor: "staff" as const,
        shopId: shop.id,
        tripId: reef.id,
        fullName,
        email: `today-review-${index}@example.com`,
      })),
    );
    if (!party.ok) throw new Error(`booking failed: ${party.reason}`);
    for (const [index, seat] of party.bookings.entries()) {
      const result = await submitTripReview(db, {
        bookingId: seat.bookingId,
        rating: 5,
        comment: `Superb dive ${index + 1}`,
      });
      if (!result.ok) throw new Error(`review refused: ${result.reason}`);
      if (result.published) throw new Error("expected a review held for moderation");
      const [row] = await db
        .select({ id: tripReviews.id })
        .from(tripReviews)
        .where(eq(tripReviews.bookingId, seat.bookingId));
      if (!row) throw new Error("review row missing");
      reviewIds.push(row.id);
    }
    return { db, shop, reviewIds };
  }

  it("emits no row at all when nothing is waiting", async () => {
    const { db, shop } = await shopWithReviewsWaiting([]);

    const work = await getTodayWork(db, unfilteredToday(shop));

    expect(work.actions.some((action) => action.id === "reviews:pending")).toBe(false);
  });

  it("lands on the one waiting review's own anchor when it is the only one", async () => {
    const { db, shop, reviewIds } = await shopWithReviewsWaiting(["Reviewing Diver"]);

    const work = await getTodayWork(db, unfilteredToday(shop));
    const rows = work.actions.filter((action) => action.id === "reviews:pending");

    // Still one row — the destination sharpens, the queue never grows.
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "reviews_pending",
      urgency: "later",
      dueAt: null,
      // `review-<id>` is the reviews list's own row anchor, the same fragment a
      // refused hide already redirects back to.
      href: `/shop/${shop.slug}/reviews#review-${reviewIds[0]}`,
    });
  });

  it("keeps the bare index once there is no single review to mean", async () => {
    const { db, shop } = await shopWithReviewsWaiting(["First Diver", "Second Diver"]);

    const work = await getTodayWork(db, unfilteredToday(shop));
    const rows = work.actions.filter((action) => action.id === "reviews:pending");

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "reviews_pending",
      urgency: "later",
      dueAt: null,
      href: `/shop/${shop.slug}/reviews`,
    });
  });
});

/**
 * The inbox's one row (ADR 20260907-two-way-inbox): what nobody has answered
 * yet, counted once for the whole shop and pointing at the page that empties
 * it. The demo seed leaves three messages unanswered
 * (`src/db/seed/inbox.ts`), which is what this counts.
 */
describe("unanswered messages", () => {
  const ctx = fileScopedShopContext();

  async function unansweredRow() {
    const { db, shop } = ctx;
    const work = await getTodayWork(db, unfilteredToday(shop));
    return work.actions.filter((action) => action.id === "inbox:unanswered");
  }

  it("counts what the shop has not answered and points at the inbox", async () => {
    const { shop } = ctx;
    const rows = await unansweredRow();

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: "unanswered_messages",
      urgency: "later",
      dueAt: null,
      href: `/shop/${shop.slug}/inbox`,
    });
    // The demo shop also holds seven open date requests.
    expect(rows[0]?.subject).toBe("3 messages and 7 date requests are waiting on an answer.");
  });

  it("counts only course inquiries while date requests are switched off", async () => {
    const { db, shop } = ctx;
    const courseAsks = await db
      .select({ id: interests.id })
      .from(interests)
      .where(
        and(
          eq(interests.shopId, shop.id),
          eq(interests.scope, "date"),
          isNull(interests.closedAt),
          isNotNull(interests.courseId),
        ),
      );
    await db.update(shops).set({ dateRequestsEnabled: false }).where(eq(shops.id, shop.id));
    const [row] = await unansweredRow();
    expect(row?.subject).not.toContain("7 date requests");
    expect(row?.subject).toBe(
      unansweredMessagesSubjectText(staffTranslator("en-US"), {
        messages: 3,
        dateRequests: courseAsks.length,
      }),
    );
  });

  it("grows by one message and renders nothing once every one is answered", async () => {
    const { db, shop } = ctx;
    const recorded = await recordInboundMessage(db, {
      senderAuthenticated: true,
      shopId: shop.id,
      channel: "email",
      fromAddress: "someone.new@example.net",
      body: "Do you run night dives?",
      receivedAt: nowDate(),
      providerMessageId: "today-inbox-1",
    });
    if (recorded.status !== "recorded") throw new Error("message not recorded");
    expect((await unansweredRow())[0]?.subject).toBe(
      "4 messages and 7 date requests are waiting on an answer.",
    );

    const live = await db
      .select({ id: inboundMessages.id })
      .from(inboundMessages)
      .where(and(eq(inboundMessages.shopId, shop.id), isNull(inboundMessages.deletedAt)));
    for (const row of live) await markInboundAnswered(db, shop.id, row.id);
    // The date requests are what is left, and the row now opens Requests.
    const [left] = await unansweredRow();
    expect(left).toMatchObject({
      subject: "7 date requests are waiting on an answer.",
      href: `/shop/${shop.slug}/requests`,
    });
    const open = await db
      .select({ id: interests.id })
      .from(interests)
      .where(
        and(eq(interests.shopId, shop.id), eq(interests.scope, "date"), isNull(interests.closedAt)),
      );
    for (const row of open) {
      await setDateInterestOutcome(db, {
        shopId: shop.id,
        interestId: row.id,
        outcome: "done",
        now: nowDate(),
      });
    }

    // Nothing waiting, no row — the queue never carries a zero.
    expect(await unansweredRow()).toHaveLength(0);
  });
});

describe("unfiled incident reports on Today (safety sheet 2026-10-15, item 3)", () => {
  async function today(
    db: AppDb,
    shop: { id: string; slug: string; timezone: string },
    viewer?: string,
  ) {
    return getTodayWork(db, {
      ...unfilteredToday(shop, nowDate()),
      locale: "en-US",
      includeOpsAlerts: false,
      withForecast: true,
      viewerPersonId: viewer,
    });
  }

  it("tells the owner, and never a crew member, even the one who wrote it", async () => {
    const { db, shop } = ctx;
    const staff = await listStaff(db, shop.id);
    const owner = staff.find((member) => member.roles.includes("owner"))?.person;
    const crew = staff.find((member) => member.roles.includes("divemaster"))?.person;
    const [trip] = await upcomingTripsWithCounts(db, shop.id);
    if (!owner || !crew || !trip) throw new Error("expected seeded staff and a departure");
    await db.delete(incidentReports).where(eq(incidentReports.shopId, shop.id));
    await db
      .insert(tripAssignments)
      .values({ shopId: shop.id, tripId: trip.id, personId: crew.id })
      .onConflictDoNothing();
    const started = await startIncidentReport(db, {
      shopId: shop.id,
      tripId: trip.id,
      actorPersonId: crew.id,
    });
    if (!started.ok) throw new Error("expected a draft");

    const unfiled = (work: Awaited<ReturnType<typeof today>>) =>
      work.actions.filter((action) => action.kind === "incident_report_unfiled");
    const forOwner = unfiled(await today(db, shop, owner.id));
    expect(forOwner).toHaveLength(1);
    expect(forOwner[0]?.href).toBe(
      `/shop/${shop.slug}/trips/${trip.id}/incidents/${started.reportId}`,
    );
    expect(forOwner[0]?.subject).toContain(crew.fullName);
    // The writer may read their own draft, but the line names the shop's
    // drafts, which a crew member may not read: it stays the owner's.
    expect(unfiled(await today(db, shop, crew.id))).toEqual([]);
    // No reader named, no line: the digest reads the day with nobody behind it.
    expect(unfiled(await today(db, shop))).toEqual([]);
  });
});
