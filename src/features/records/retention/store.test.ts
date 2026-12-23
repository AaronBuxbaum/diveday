import { eq, inArray } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { getBookingPayment } from "@/db/money/payments";
import * as schema from "@/db/schema/index";
import {
  accountSessions,
  activityEvents,
  bookingPaymentEvents,
  notificationDeliveries,
  stripeWebhookEvents,
  tripReadMarks,
  userAccounts,
} from "@/db/schema/index";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { setupRequestForRetention } from "@/test/retention-setup-request";
import { openSeatCheckout } from "@/test/seat-paid-by-two-checkouts";
import { setBookingPayment } from "@/test/seat-payment";
import { activityRetentionDays, RETENTION_DAYS } from "./rules";
import { pruneExpiredRecords } from "./store";
import { daysAgo, NOW } from "./store.test-support";

async function retentionContext() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [entry] = await getTripRoster(db, shop.id, reef.id);
  if (!entry) throw new Error("demo booking missing");
  const [owner] = await db.select().from(userAccounts).limit(1);
  return { db, shop, reef, entry, owner };
}

function outcomeFor(summary: Awaited<ReturnType<typeof pruneExpiredRecords>>, table: string) {
  const outcome = summary.outcomes.find((row) => row.table === table);
  if (!outcome) throw new Error(`no prune outcome for ${table}`);
  return outcome;
}

// One seeded database; rollback per test. Nothing here commits or races.
const ctx = fileScopedShopContext();

describe("pruneExpiredRecords", () => {
  it("deletes stripe webhook events past the window and keeps everything inside it", async () => {
    const { db } = await retentionContext();
    const window = RETENTION_DAYS.stripe_webhook_events;
    await db.insert(stripeWebhookEvents).values([
      {
        id: "evt_ancient",
        type: "account.updated",
        account: "acct_1",
        occurredAt: daysAgo(window + 1),
      },
      // One day inside the window: kept. This is the row whose `occurred_at`
      // `hasNewerAccountUpdate` still needs as chronological evidence.
      {
        id: "evt_recent",
        type: "account.updated",
        account: "acct_1",
        occurredAt: daysAgo(window - 1),
      },
    ]);

    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "stripe_webhook_events").deleted).toBe(1);

    const remaining = await db.select({ id: stripeWebhookEvents.id }).from(stripeWebhookEvents);
    expect(remaining.map((row) => row.id)).toEqual(["evt_recent"]);
  });

  it("never prunes a webhook event inside Stripe's own retry window", async () => {
    const { db } = await retentionContext();
    // A failed delivery from three days ago whose claim was released: Stripe is
    // still retrying it, and its row is the evidence a *newer* account.updated
    // is compared against. Pruning it is the fail-open the review named.
    await db.insert(stripeWebhookEvents).values({
      id: "evt_retrying",
      type: "account.updated",
      account: "acct_1",
      occurredAt: daysAgo(3),
      claimedAt: null,
    });
    await pruneExpiredRecords(db, { now: NOW });
    const [row] = await db
      .select()
      .from(stripeWebhookEvents)
      .where(eq(stripeWebhookEvents.id, "evt_retrying"));
    expect(row).toBeDefined();
  });

  it("prunes notification deliveries and activity events on their own windows", async () => {
    const { db, shop, reef, entry } = await retentionContext();
    const deliveryWindow = RETENTION_DAYS.notification_deliveries;
    const insertedDeliveries = await db
      .insert(notificationDeliveries)
      .values([
        {
          shopId: shop.id,
          bookingId: entry.booking.id,
          kind: "booking_confirmation",
          status: "sent",
          attemptedAt: daysAgo(deliveryWindow + 1),
        },
        {
          shopId: shop.id,
          bookingId: entry.booking.id,
          kind: "waiver_request",
          status: "sent",
          attemptedAt: daysAgo(deliveryWindow - 1),
        },
      ])
      .returning({ id: notificationDeliveries.id });
    const ancientDelivery = insertedDeliveries[0];
    const recentDelivery = insertedDeliveries[1];
    if (!ancientDelivery || !recentDelivery) throw new Error("delivery insert failed");

    const activityWindow = RETENTION_DAYS.activity_events;
    const seededActivity = await db
      .select({ id: activityEvents.id })
      .from(activityEvents)
      .where(eq(activityEvents.shopId, shop.id));
    await db.insert(activityEvents).values([
      {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: entry.booking.id,
        actorPersonId: entry.person.id,
        code: "counter_check_in",
        params: { diver: "Ancient" },
        occurredAt: daysAgo(activityWindow + 1),
      },
      {
        shopId: shop.id,
        tripId: reef.id,
        bookingId: entry.booking.id,
        actorPersonId: entry.person.id,
        code: "counter_check_in",
        params: { diver: "Recent" },
        occurredAt: daysAgo(activityWindow - 1),
      },
    ]);

    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "notification_deliveries").deleted).toBe(1);
    expect(outcomeFor(summary, "activity_events").deleted).toBe(1);

    const deliveries = await db
      .select({ id: notificationDeliveries.id })
      .from(notificationDeliveries);
    expect(deliveries.map((row) => row.id)).toContain(recentDelivery.id);
    expect(deliveries.map((row) => row.id)).not.toContain(ancientDelivery.id);

    const activity = await db
      .select({ id: activityEvents.id })
      .from(activityEvents)
      .where(eq(activityEvents.shopId, shop.id));
    // The seeded rows plus the one recent insert; the ancient one is gone.
    expect(activity).toHaveLength(seededActivity.length + 1);
  });

  // A session carries its device's IP address and user agent. It ages out on
  // its own expiry, which every use slides forward, so a session still honoured
  // is never eligible however long ago it was created.
  it("prunes only long-expired sessions, with their IP and user agent, never a live one", async () => {
    const { db, shop, owner } = await retentionContext();
    if (!owner) throw new Error("seeded user account missing");
    const window = RETENTION_DAYS.account_sessions;
    const session = (token: string, expiresAt: Date) => ({
      userAccountId: owner.id,
      personId: owner.personId,
      shopId: shop.id,
      shopSlug: shop.slug,
      roles: ["owner"],
      name: "Retention session",
      token,
      expiresAt,
      ipAddress: "203.0.113.7",
      userAgent: "Retention/1.0",
      createdAt: daysAgo(window * 10),
    });
    await db
      .insert(accountSessions)
      .values([
        session("session-long-dead", daysAgo(window + 1)),
        session("session-recently-dead", daysAgo(window - 1)),
        session("session-still-live", new Date(NOW.getTime() + 60 * 60 * 1000)),
      ]);

    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "account_sessions").deleted).toBe(1);
    const remaining = await db
      .select({ token: accountSessions.token })
      .from(accountSessions)
      .where(eq(accountSessions.name, "Retention session"));
    expect(remaining.map((row) => row.token).sort()).toEqual([
      "session-recently-dead",
      "session-still-live",
    ]);
  });

  // H-20260916-far-deletion-promise-reach: booking links age out on the same clock, and the
  // assertion that protects a diver is the narrow one — a row whose
  // `expires_at` is still ahead survives *whatever* its `revoked_at` or its
  // age, because a revoked link can still be inside its life and the dead-link
  // page reads it there.
  it("prunes only long-expired booking links, never one still inside its life", async () => {
    const { db, shop, entry } = await retentionContext();
    const window = RETENTION_DAYS.booking_capabilities;
    const live = new Date(NOW.getTime() + 60 * 60 * 1000);
    // One live row per booking, purpose and audience, so each
    // unrevoked row takes its own purpose; rows are told apart by id.
    type Purpose = "readiness" | "confirm" | "claim";
    const link = (purpose: Purpose, expiresAt: Date, revokedAt: Date | null = null) => ({
      shopId: shop.id,
      bookingId: entry.booking.id,
      purpose,
      keyVersion: 1,
      issuedAt: daysAgo(window * 4),
      expiresAt,
      revokedAt,
    });
    const labelById = new Map<string, string>();
    for (const [label, row] of [
      ["cap-long-dead", link("readiness", daysAgo(window + 1))],
      ["cap-long-dead-revoked", link("readiness", daysAgo(window + 1), daysAgo(window + 30))],
      ["cap-recently-dead", link("confirm", daysAgo(window - 1))],
      ["cap-still-live", link("claim", live)],
      // Revoked long ago, issued long ago, not yet expired: kept. Pruning on
      // `revoked_at` or on age is exactly the mistake this row is here for.
      ["cap-revoked-unexpired", link("readiness", live, daysAgo(window * 2))],
    ] as const) {
      const [inserted] = await db.insert(schema.bookingCapabilities).values(row).returning();
      if (inserted) labelById.set(inserted.id, label);
    }

    const summary = await pruneExpiredRecords(db, { now: NOW });
    // At least ours: the seed may hold links of its own that are long dead.
    expect(outcomeFor(summary, "booking_capabilities").deleted).toBeGreaterThanOrEqual(2);

    const remaining = (await db.select().from(schema.bookingCapabilities))
      .flatMap((row) => labelById.get(row.id) ?? [])
      .sort();
    expect(remaining).toEqual(["cap-recently-dead", "cap-revoked-unexpired", "cap-still-live"]);
  });

  it("leaves a freshly written money trail entirely alone", async () => {
    const { db, shop, entry } = await retentionContext();
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: entry.booking.id,
      status: "paid",
      currency: "usd",
      amountCents: 18_000,
      operation: "checkout_settled",
    });
    const before = await db.select().from(bookingPaymentEvents);
    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "booking_payment_events").deleted).toBe(0);
    expect(await db.select().from(bookingPaymentEvents)).toHaveLength(before.length);
  });

  // The newest entry is the booking's payment state: pruning it
  // would turn a seat paid years ago into one that sailed owing.
  it("prunes old money entries but never a booking's newest one", async () => {
    const { db, shop, entry } = await retentionContext();
    const long = new Date(NOW.getTime() - 3_000 * 24 * 60 * 60_000);
    const longer = new Date(long.getTime() - 24 * 60 * 60_000);
    const write = (status: "deposit_paid" | "paid", occurredAt: Date) =>
      db
        .insert(bookingPaymentEvents)
        .values({
          shopId: shop.id,
          bookingId: entry.booking.id,
          status,
          currency: "usd",
          operation: "manual_mark",
          occurredAt,
        })
        .returning({ id: bookingPaymentEvents.id });
    const [deposit] = await write("deposit_paid", longer);
    const [paid] = await write("paid", long);
    await pruneExpiredRecords(db, { now: NOW });
    const left = (
      await db
        .select({ id: bookingPaymentEvents.id })
        .from(bookingPaymentEvents)
        .where(eq(bookingPaymentEvents.bookingId, entry.booking.id))
    ).map((row) => row.id);
    expect(left).toEqual([paid?.id]);
    expect(left).not.toContain(deposit?.id);
    expect((await getBookingPayment(db, shop.id, entry.booking.id))?.status).toBe("paid");
  });

  it("keeps the newest entry of each payment a seat holds, not only the newest of all", async () => {
    const { db, shop, reef, entry } = await retentionContext();
    const longAgo = (day: number) => new Date(NOW.getTime() - (3_000 - day) * 24 * 60 * 60_000);
    const seat = { shopId: shop.id, bookingId: entry.booking.id, currency: "usd" as const };
    const open = (name: string) =>
      openSeatCheckout(db, {
        shopId: shop.id,
        tripId: reef.id,
        bookingIds: [entry.booking.id],
        cents: 3_000,
        isDeposit: name === "deposit",
        accountId: "acct_prune",
        sessionId: `cs_prune_${name}`,
        paymentIntentId: `pi_prune_${name}`,
      });
    const deposit = await open("deposit");
    const balance = await open("balance");
    const card = { ...seat, provider: "stripe", operation: "checkout_settled" as const };
    const settled = (checkoutId: string, amountCents: number, held: number, day: number) => ({
      ...card,
      status: "deposit_paid" as const,
      providerRef: "cs_prune",
      sourceKind: "checkout" as const,
      checkoutId,
      amountCents,
      sourceHeldCents: held,
      occurredAt: longAgo(day),
    });
    await db
      .insert(bookingPaymentEvents)
      .values([
        settled(deposit.id, 2_000, 2_000, 0),
        settled(deposit.id, 3_000, 3_000, 1),
        settled(balance.id, 5_000, 2_000, 2),
        settled(balance.id, 6_000, 3_000, 3),
      ]);
    await pruneExpiredRecords(db, { now: NOW });
    const left = await db
      .select({
        checkoutId: bookingPaymentEvents.checkoutId,
        total: bookingPaymentEvents.amountCents,
      })
      .from(bookingPaymentEvents)
      .where(eq(bookingPaymentEvents.bookingId, entry.booking.id))
      .orderBy(bookingPaymentEvents.occurredAt);
    expect(left).toEqual([
      { checkoutId: deposit.id, total: 3_000 },
      { checkoutId: balance.id, total: 6_000 },
    ]);
  });

  it("is idempotent: a second pass with nothing eligible deletes nothing", async () => {
    const { db } = await retentionContext();
    await db.insert(stripeWebhookEvents).values({
      id: "evt_ancient",
      type: "invoice.paid",
      account: null,
      occurredAt: daysAgo(RETENTION_DAYS.stripe_webhook_events + 5),
    });
    const first = await pruneExpiredRecords(db, { now: NOW });
    const second = await pruneExpiredRecords(db, { now: NOW });
    expect(first.totalDeleted).toBe(1);
    expect(second.totalDeleted).toBe(0);
    expect(second.failedTables).toEqual([]);
  });

  it("prunes a stale shift handoff and leaves this morning's alone", async () => {
    // The catch-up strip's window, a per-code rule inside
    // `activity_events`: the prune is what enforces the boundary. A
    // check-in is the shop's trail first, desk-flagged or not, and keeps its years.
    const { db, shop, reef, entry } = await retentionContext();
    expect(activityRetentionDays("counter_check_in")).toBe(RETENTION_DAYS.activity_events);
    const stale = daysAgo(activityRetentionDays("desk_gear_changed") + 1);
    const line = { shopId: shop.id, tripId: reef.id, bookingId: entry.booking.id };
    const kept = { ...line, actorPersonId: entry.person.id, params: { diver: "Kept" } };
    const written = await db
      .insert(activityEvents)
      .values([
        { ...line, code: "desk_pickup_set", occurredAt: stale },
        { ...line, code: "desk_gear_changed", occurredAt: daysAgo(1) },
        { ...kept, code: "counter_check_in", occurredAt: stale },
      ])
      .returning({ id: activityEvents.id });
    await db.insert(tripReadMarks).values({
      shopId: shop.id,
      tripId: reef.id,
      personId: entry.person.id,
      lastSeenAt: daysAgo(RETENTION_DAYS.trip_read_marks + 1),
    });

    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "activity_events").deleted).toBe(1);
    expect(outcomeFor(summary, "trip_read_marks").deleted).toBe(1);
    const left = await db
      .select({ code: activityEvents.code })
      .from(activityEvents)
      .where(
        inArray(
          activityEvents.id,
          written.map((row) => row.id),
        ),
      );
    expect(left.map((row) => row.code).sort()).toEqual(["counter_check_in", "desk_gear_changed"]);
    expect(await db.select().from(tripReadMarks)).toHaveLength(0);
  });

  it("prunes demo entries past their window and keeps the recent ones", async () => {
    const { db } = await retentionContext();
    await db.insert(schema.demoEntries).values([
      { source: "home-hero", role: "owner", enteredAt: daysAgo(RETENTION_DAYS.demo_entries + 1) },
      { source: "pricing", role: "owner", enteredAt: daysAgo(1) },
    ]);
    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "demo_entries").deleted).toBe(1);
    const left = await db.select({ source: schema.demoEntries.source }).from(schema.demoEntries);
    expect(left).toEqual([{ source: "pricing" }]);
  });

  it("prunes only finished sends past their window, never one the drain could still offer", async () => {
    const { db, shop } = await retentionContext();
    const window = RETENTION_DAYS.notification_send_queue;
    const old = daysAgo(window + 1);
    type Send = typeof schema.notificationSendQueue.$inferInsert;
    const row = (key: string, status: Send["status"], extra: Partial<Send> = {}): Send => ({
      shopId: shop.id,
      idempotencyKey: `retention-${key}`,
      status,
      payloadSealed: null,
      nextAttemptAt: old,
      createdAt: old,
      updatedAt: old,
      ...extra,
    });
    await db.insert(schema.notificationSendQueue).values([
      row("sent-old", "sent"),
      row("failed-old", "failed"),
      row("sent-recent", "sent", { updatedAt: daysAgo(window - 1) }),
      // Work in flight, and a parked row still holding its payload: neither is
      // finished, whatever its age.
      row("queued-old", "queued", { payloadSealed: "sealed" }),
      row("processing-old", "processing", { payloadSealed: "sealed" }),
      row("parked-old", "failed", {
        payloadSealed: "sealed",
        errorCode: "sealed_payload_unreadable",
      }),
    ]);

    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "notification_send_queue").deleted).toBe(2);
    const left = await db
      .select({ key: schema.notificationSendQueue.idempotencyKey })
      .from(schema.notificationSendQueue);
    expect(
      left
        .map((r) => r.key)
        .filter((k) => k.startsWith("retention-"))
        .sort(),
    ).toEqual([
      "retention-parked-old",
      "retention-processing-old",
      "retention-queued-old",
      "retention-sent-recent",
    ]);
  });

  it("prunes a waiver link's delivery outcome past its window and keeps the recent one", async () => {
    const { db, shop } = await retentionContext();
    const [record] = await db
      .select({ id: schema.waiverRecords.id })
      .from(schema.waiverRecords)
      .where(eq(schema.waiverRecords.shopId, shop.id))
      .limit(1);
    if (!record) throw new Error("seeded waiver record missing");
    await db
      .delete(schema.waiverDeliveries)
      .where(eq(schema.waiverDeliveries.waiverRecordId, record.id));
    const window = RETENTION_DAYS.waiver_deliveries;
    await db.insert(schema.waiverDeliveries).values([
      {
        shopId: shop.id,
        waiverRecordId: record.id,
        channel: "email",
        status: "failed",
        detail: "Mailbox does not exist",
        attemptedAt: daysAgo(window + 1),
      },
      {
        shopId: shop.id,
        waiverRecordId: record.id,
        channel: "sms",
        status: "sent",
        attemptedAt: daysAgo(window - 1),
      },
    ]);

    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "waiver_deliveries").deleted).toBe(1);
    const left = await db
      .select({ channel: schema.waiverDeliveries.channel })
      .from(schema.waiverDeliveries)
      .where(eq(schema.waiverDeliveries.waiverRecordId, record.id));
    expect(left).toEqual([{ channel: "sms" }]);
  });

  it("prunes a set-up request and receipt metadata past its window, with its setup link, and keeps a recent one", async () => {
    const { db } = await retentionContext();
    const window = RETENTION_DAYS.setup_requests;
    const [stale, fresh] = await db
      .insert(schema.setupRequests)
      .values([
        setupRequestForRetention("Stale Lead", daysAgo(window + 1)),
        setupRequestForRetention("Fresh Lead", daysAgo(1)),
      ])
      .returning({ id: schema.setupRequests.id });
    if (!stale || !fresh) throw new Error("insert failed");
    const link = { setupRequestId: stale.id, expiresAt: daysAgo(window - 7) };
    await db
      .insert(schema.capabilities)
      .values({ ...link, purpose: "shop_setup", tokenHash: "retention-stale-link" });

    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(outcomeFor(summary, "setup_requests").deleted).toBe(1);
    expect(
      await db
        .select({ id: schema.capabilities.id })
        .from(schema.capabilities)
        .where(eq(schema.capabilities.setupRequestId, stale.id)),
    ).toEqual([]);
    const left = await db
      .select({ shopName: schema.setupRequests.shopName })
      .from(schema.setupRequests)
      .where(eq(schema.setupRequests.source, "retention-test"));
    expect(left).toEqual([{ shopName: "Fresh Lead" }]);
  });

  it("reports a per-table outcome for every retained table, with the window applied", async () => {
    const { db } = await retentionContext();
    const summary = await pruneExpiredRecords(db, { now: NOW });
    expect(summary.outcomes.map((row) => row.table).sort()).toEqual(
      Object.keys(RETENTION_DAYS).sort(),
    );
    for (const outcome of summary.outcomes) {
      expect(outcome.retentionDays).toBe(RETENTION_DAYS[outcome.table]);
      expect(outcome.failed).toBe(false);
      expect(outcome.capped).toBe(false);
    }
  });
});
