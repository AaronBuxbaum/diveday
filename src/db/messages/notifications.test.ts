import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import {
  bookings,
  interests,
  notificationDeliveries,
  notificationSendQueue,
  peopleWithRemoved,
  shops,
} from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type {
  Notification,
  NotificationDelivery,
  NotificationProvider,
} from "@/lib/messages/notifications";
import { nowMs } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { departureInterest } from "@/test/interests";
import { listNotificationDeliveryIssues } from "./notification-deliveries";
import {
  drainNotificationRetries,
  recordNotificationDelivery,
  retryBookingConfirmation,
  sendNotification,
  sendNotificationBatch,
} from "./notifications";
import { failsRetryably, linkBearing, TOKEN } from "./notifications.test-support";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

async function seededBooking() {
  const { db, shop } = ctx;
  const [trip] = await upcomingTripsWithCounts(db, shop.id);
  if (!trip) throw new Error("demo trip missing");
  const booking = await createBooking(db, {
    actor: "staff",
    shopId: shop.id,
    tripId: trip.id,
    fullName: "Nora Quinn",
    email: "nora@example.com",
  });
  if (!booking.ok) throw new Error(`booking failed: ${booking.reason}`);
  return { db, shop, trip, booking };
}

/**
 * A notification the schema refuses never reaches a provider, so calling it a
 * `provider_error` names a call that did not happen — and because that code is
 * retryable, it was also written into `notification_send_queue` to fail
 * identically on every drain until the attempt cap. Nothing about the payload
 * changes between attempts, so there was never a run in which it could succeed.
 */
describe("a notification the schema will not take", () => {
  it("is refused without a provider call, and never enters the retry queue", async () => {
    const { db, shop, trip, booking } = await seededBooking();
    const seen: Notification[] = [];
    const watching: NotificationProvider = {
      async send(notification) {
        seen.push(notification);
        return { status: "sent", providerMessageId: "should-never-happen" };
      },
    };
    const invalid = {
      kind: "booking_confirmation",
      bookingId: booking.bookingId,
      shopId: shop.id,
      // Not an address. Nothing downstream can make this sendable.
      to: "not-an-address",
      locale: "en-US",
      diverName: "Nora Quinn",
      shopName: shop.name,
      tripTitle: trip.title,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      timezone: shop.timezone,
    } as unknown as Notification;

    const delivery = await sendNotification(db, invalid, watching);

    expect(delivery).toMatchObject({
      status: "failed",
      retryable: false,
      errorCode: "invalid_notification",
    });
    // The provider was never asked.
    expect(seen).toHaveLength(0);
    // And nothing was left behind to re-fail on every future drain.
    expect(await db.select().from(notificationSendQueue)).toHaveLength(0);
  });
});

/**
 * **A fan-out is exactly where one bad row must not be everyone else's
 * problem**.
 *
 * The batch used to wrap its whole hundred in one try. `notify` parses hard, so
 * a single member the schema refused threw out of it, and every member of that
 * chunk was reported failed *and* written into `notification_send_queue` —
 * ninety-nine notifications that never reached the provider, queued to be sent
 * late for a reason that had nothing to do with any of them.
 */
describe("a batch carrying one notification the schema will not take", () => {
  it("still delivers the valid members, and refuses only the bad one", async () => {
    const { db, shop, trip, booking } = await seededBooking();
    const seen: Notification[] = [];
    const watching: NotificationProvider = {
      async send(notification) {
        seen.push(notification);
        return { status: "sent", providerMessageId: `sent-${seen.length}` };
      },
    };
    const confirmation = (to: string): Notification =>
      ({
        kind: "booking_confirmation",
        bookingId: booking.bookingId,
        shopId: shop.id,
        to,
        locale: "en-US",
        diverName: "Nora Quinn",
        shopName: shop.name,
        tripTitle: trip.title,
        startsAt: trip.startsAt,
        endsAt: trip.endsAt,
        timezone: shop.timezone,
      }) as unknown as Notification;

    // The bad one sits in the middle on purpose: a fix that merely dropped
    // invalid members would still pass with it first or last, and would return
    // the third diver's delivery against the second diver's row.
    const deliveries = await sendNotificationBatch(
      db,
      [
        confirmation("first@example.com"),
        confirmation("not-an-address"),
        confirmation("third@example.com"),
      ],
      watching,
    );

    expect(deliveries).toHaveLength(3);
    expect(deliveries[0]).toMatchObject({ status: "sent" });
    expect(deliveries[1]).toMatchObject({
      status: "failed",
      retryable: false,
      errorCode: "invalid_notification",
    });
    expect(deliveries[2]).toMatchObject({ status: "sent" });
    // The provider saw the two good ones and only those, in their own order.
    expect(seen.map((notification) => notification.to)).toEqual([
      "first@example.com",
      "third@example.com",
    ]);
  });

  it("leaves nothing behind to re-fail on every future drain", async () => {
    const { db, shop, trip, booking } = await seededBooking();
    const invalid = {
      kind: "booking_confirmation",
      bookingId: booking.bookingId,
      shopId: shop.id,
      to: "not-an-address",
      locale: "en-US",
      diverName: "Nora Quinn",
      shopName: shop.name,
      tripTitle: trip.title,
      startsAt: trip.startsAt,
      endsAt: trip.endsAt,
      timezone: shop.timezone,
    } as unknown as Notification;

    await sendNotificationBatch(db, [invalid], {
      async send() {
        throw new Error("the provider must never be asked");
      },
    });

    expect(await db.select().from(notificationSendQueue)).toHaveLength(0);
  });
});

describe("notification delivery status", () => {
  it("queues a retryable provider failure and drains it later", async () => {
    const { db, shop, trip, booking } = await seededBooking();
    const notification: Notification = {
      kind: "booking_confirmation",
      bookingId: booking.bookingId,
      shopId: shop.id,
      to: "nora@example.com",
      locale: "en-US",
      diverName: "Nora Quinn",
      shopName: shop.name,
      tripTitle: trip.title,
      startsAt: new Date("2026-08-01T12:00:00.000Z"),
      endsAt: new Date("2026-08-01T15:00:00.000Z"),
      timezone: shop.timezone,
    };
    let attempts = 0;
    const provider: NotificationProvider = {
      async send() {
        attempts += 1;
        return attempts === 1
          ? ({
              status: "failed",
              retryable: true,
              httpStatus: 429,
              retryAfterMs: 1,
            } satisfies NotificationDelivery)
          : { status: "sent", providerMessageId: "retry-success" };
      },
    };

    await expect(sendNotification(db, notification, provider)).resolves.toMatchObject({
      status: "failed",
      retryable: true,
    });
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await expect(drainNotificationRetries(db, { provider })).resolves.toMatchObject({
      scanned: 1,
      sent: 1,
    });
    expect(attempts).toBe(2);
    await expect(
      db.select().from(notificationSendQueue).where(eq(notificationSendQueue.shopId, shop.id)),
    ).resolves.toMatchObject([
      { status: "sent", providerMessageId: "retry-success", payloadSealed: null },
    ]);
  });

  it("clears the payload when a retry reaches a terminal failure", async () => {
    const { db, shop, trip, booking } = await seededBooking();
    const notification: Notification = {
      kind: "booking_confirmation",
      bookingId: booking.bookingId,
      shopId: shop.id,
      to: "nora@example.com",
      locale: "en-US",
      diverName: "Nora Quinn",
      shopName: shop.name,
      tripTitle: trip.title,
      startsAt: new Date("2026-08-01T12:00:00.000Z"),
      endsAt: new Date("2026-08-01T15:00:00.000Z"),
      timezone: shop.timezone,
    };
    let attempts = 0;
    const provider: NotificationProvider = {
      async send() {
        attempts += 1;
        return attempts === 1
          ? { status: "failed", retryable: true, errorCode: "temporary_failure" }
          : { status: "failed", retryable: false, errorCode: "permanent_failure" };
      },
    };

    await sendNotification(db, notification, provider);
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, shop.id));

    await expect(drainNotificationRetries(db, { provider })).resolves.toMatchObject({ failed: 1 });
    await expect(
      db.select().from(notificationSendQueue).where(eq(notificationSendQueue.shopId, shop.id)),
    ).resolves.toMatchObject([
      { status: "failed", payloadSealed: null, errorCode: "permanent_failure" },
    ]);
  });

  it("shows a failed booking email on the shop dashboard query", async () => {
    const { db, shop, trip, booking } = await seededBooking();
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.bookingId,
      kind: "booking_confirmation",
      delivery: {
        status: "failed",
        retryable: true,
        httpStatus: 429,
        errorCode: "rate_limit_exceeded",
        detail: "slow down",
      },
    });

    await expect(listNotificationDeliveryIssues(db, shop.id)).resolves.toMatchObject([
      {
        // Send diagnostics are distinct from later provider webhook outcomes.
        delivery: {
          kind: "booking_confirmation",
          status: "failed",
          sendHttpStatus: 429,
          sendErrorCode: "rate_limit_exceeded",
          sendError: "slow down",
        },
        person: { fullName: "Nora Quinn" },
        trip: { id: trip.id },
      },
    ]);
  });

  it("updates an issue to sent when the same booking notification later succeeds", async () => {
    const { db, shop, booking } = await seededBooking();
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.bookingId,
      kind: "waiver_request",
      delivery: { status: "not_configured" },
    });
    advanceClock();
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.bookingId,
      kind: "waiver_request",
      delivery: { status: "sent", providerMessageId: "resend-message-id" },
    });

    await expect(listNotificationDeliveryIssues(db, shop.id)).resolves.toEqual([]);
  });

  it("refuses to create a status record for a booking outside the shop", async () => {
    const { db, booking } = await seededBooking();

    await expect(
      recordNotificationDelivery(db, {
        shopId: "00000000-0000-4000-8000-000000000099",
        bookingId: booking.bookingId,
        kind: "booking_confirmation",
        delivery: { status: "failed" },
      }),
    ).resolves.toBeNull();
  });

  it("retries a confirmation by updating its one row, a once-only kind (issue #2728)", async () => {
    const { db, shop, booking } = await seededBooking();
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.bookingId,
      kind: "booking_confirmation",
      delivery: { status: "failed" },
    });

    // No email provider is configured in tests, so the retry is recorded as
    // not_configured, over the failure rather than beside it.
    advanceClock();
    const delivery = await retryBookingConfirmation(db, shop.id, booking.bookingId);
    expect(delivery?.status).toBe("not_configured");

    const rows = await db
      .select()
      .from(notificationDeliveries)
      .where(
        and(
          eq(notificationDeliveries.shopId, shop.id),
          eq(notificationDeliveries.bookingId, booking.bookingId),
          eq(notificationDeliveries.kind, "booking_confirmation"),
        ),
      );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "not_configured" });

    const issues = await listNotificationDeliveryIssues(db, shop.id);
    const issue = issues.filter((i) => i.booking.id === booking.bookingId);
    expect(issue).toHaveLength(1);
    expect(issue[0]?.delivery.status).toBe("not_configured");
  });
});

/**
 * **No raw bearer token may sit in `notification_send_queue`**.
 *
 * The promise is `src/lib/accounts/bearer-tokens.ts`'s: a database reader — a backup, a
 * support query, a leaked dump — must not come away holding usable
 * credentials. Everywhere else in this schema the token exists only as a
 * SHA-256 digest, and the queue's own idempotency key already refuses it
 * (`notificationIdempotencyKey` keys by `tokenId`, pinned in
 * `src/lib/messages/notifications/index.test.ts`) — and then the row stored the whole
 * notification, URL and all, in the column next to it.
 *
 * The assertion below is deliberately **not** per kind. A per-kind test goes
 * stale the moment somebody adds a kind, and the ones that would have been
 * written for it (the four the issue named) would have missed the six others
 * that carry a capability URL. It reads every column of the stored row and
 * refuses the token's appearance anywhere in any of them, which is the shape
 * that catches a field lifted out of the blob later — exactly what
 * `recipient_email` and `booking_id` are.
 */
// The courtesy opt-out is checked before a courtesy message's
// first send, so the drain must ask again before it retries one.
describe("a courtesy message waiting in the retry queue", () => {
  const SCHEDULE = {
    locale: "en-US" as const,
    diverName: "Nora Quinn",
    tripTitle: "Two-Tank Reef",
    startsAt: new Date("2026-08-01T12:00:00.000Z"),
    endsAt: new Date("2026-08-01T15:00:00.000Z"),
    timezone: "America/New_York",
  };

  /** Fails the first send retryably, then would deliver anything it is handed. */
  function flakyProvider() {
    const sent: string[] = [];
    let calls = 0;
    const provider: NotificationProvider = {
      async send(notification) {
        calls += 1;
        if (calls === 1) return { status: "failed", retryable: true, errorCode: "throttled" };
        sent.push(notification.kind);
        return { status: "sent", providerMessageId: `msg-${calls}` };
      },
    };
    return { provider, sent };
  }

  async function personOf(db: Awaited<ReturnType<typeof seededBooking>>["db"], bookingId: string) {
    const [row] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, bookingId));
    if (!row) throw new Error("booking missing");
    return row.personId;
  }

  async function queueThenOptOut(
    context: Awaited<ReturnType<typeof seededBooking>>,
    notification: Notification,
    provider: NotificationProvider,
  ) {
    const { db, shop, booking } = context;
    await expect(sendNotification(db, notification, provider)).resolves.toMatchObject({
      status: "failed",
      retryable: true,
    });
    await db
      .update(peopleWithRemoved)
      .set({ courtesyEmailOptOutAt: new Date("2026-07-20T00:00:00.000Z") })
      .where(eq(peopleWithRemoved.id, await personOf(db, booking.bookingId)));
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, shop.id));
  }

  it("drops a cold invitation whose recipient opted out after it was queued", async () => {
    const context = await seededBooking();
    const { db, shop, trip, booking } = context;
    const personId = await personOf(db, booking.bookingId);
    const [invitation] = await db
      .insert(interests)
      .values(departureInterest({ shopId: shop.id, tripId: trip.id, personId }))
      .returning();
    if (!invitation) throw new Error("invitation insert failed");
    const { provider, sent } = flakyProvider();
    await queueThenOptOut(
      context,
      {
        ...SCHEDULE,
        kind: "seat_offer_commercial",
        askedBy: "shop",
        interestId: invitation.id,
        shopId: shop.id,
        to: "nora@example.com",
        shopName: shop.name,
        bookingUrl: "https://diveday.test/s/blue-mantis/trips/x",
        offeredAt: new Date("2026-07-19T00:00:00.000Z"),
        unsubscribeUrl: "https://diveday.test/unsubscribe/x",
      },
      provider,
    );

    await expect(drainNotificationRetries(db, { provider })).resolves.toMatchObject({
      scanned: 1,
      sent: 0,
      failed: 1,
    });
    expect(sent).toEqual([]);
    await expect(
      db.select().from(notificationSendQueue).where(eq(notificationSendQueue.shopId, shop.id)),
    ).resolves.toMatchObject([
      { status: "failed", errorCode: "opted_out", payloadSealed: null, recipientEmail: null },
    ]);
  });

  it("drops a checkout reminder to an address whose person opted out", async () => {
    const context = await seededBooking();
    const { db, shop } = context;
    const { provider, sent } = flakyProvider();
    await queueThenOptOut(
      context,
      {
        ...SCHEDULE,
        kind: "checkout_recovery",
        checkoutId: crypto.randomUUID(),
        shopId: shop.id,
        to: "NORA@example.com",
        shopName: shop.name,
        checkoutUrl: "https://checkout.stripe.com/c/pay/cs_1",
        unsubscribeUrl: "https://diveday.test/unsubscribe/x",
      },
      provider,
    );

    await drainNotificationRetries(db, { provider });
    expect(sent).toEqual([]);
  });

  it("still retries service mail to a person who opted out of courtesy email", async () => {
    const context = await seededBooking();
    const { db, shop, booking } = context;
    const { provider, sent } = flakyProvider();
    await queueThenOptOut(
      context,
      {
        ...SCHEDULE,
        kind: "booking_confirmation",
        bookingId: booking.bookingId,
        shopId: shop.id,
        to: "nora@example.com",
        shopName: shop.name,
      },
      provider,
    );

    await expect(drainNotificationRetries(db, { provider })).resolves.toMatchObject({ sent: 1 });
    expect(sent).toEqual(["booking_confirmation"]);
  });
});

describe("what the retry queue is allowed to hold", () => {
  it.each(["email_verification", "password_reset_request", "staff_invite"])(
    "stores no part of the token anywhere on the row (%s)",
    async (kind) => {
      const { db, shop } = ctx;
      await sendNotification(db, linkBearing(shop.id, kind), failsRetryably);

      const [row] = await db
        .select()
        .from(notificationSendQueue)
        .where(eq(notificationSendQueue.shopId, shop.id));
      // Every column, not only the sealed one: the point is that nothing
      // beside it grew a copy either.
      expect(JSON.stringify(row)).not.toContain(TOKEN);
      expect(row?.payloadSealed).toMatch(/^v1\./);
      expect(row).toBeDefined();
    },
  );

  it("holds nothing at all for the one kind erasure could not reach", async () => {
    // The guardian's copy of a minor's release is addressed to a third party,
    // carries no booking by design, and is about a child who often has no
    // address of their own — so a queued row would sit in this table naming a
    // minor with none of the three handles `anonymizeDiver` sweeps on, and the
    // drain would mail the copy *after* the erasure. Nothing downstream reads
    // this message, so it is dropped instead (`dive-domain-expert` and
    // `security-reviewer`).
    const { db, shop } = ctx;
    const delivery = await sendNotification(
      db,
      {
        kind: "guardian_release_copy",
        waiverRecordId: "00000000-0000-4000-8000-00000000d001",
        shopId: shop.id,
        to: "jordan@example.invalid",
        locale: "en-US",
        guardianName: "Jordan Fischer",
        diverName: "Lena Fischer",
        shopName: "Blue Mantis Divers",
        releaseTitle: "Liability Release",
        releaseVersion: 3,
        signedAt: new Date("2026-08-01T13:00:00.000Z"),
        timezone: "America/New_York",
      } as Notification,
      failsRetryably,
    );

    // The failure is still reported as retryable — the provider said so, and
    // lying about that would hide a throttle from the logs. What changes is
    // that nobody keeps the payload.
    expect(delivery).toMatchObject({ status: "failed", retryable: true });
    expect(
      await db
        .select()
        .from(notificationSendQueue)
        .where(eq(notificationSendQueue.shopId, shop.id)),
    ).toEqual([]);
  });

  it("lifts the subject's own handles out for a message addressed to somebody else", async () => {
    // The seam the erasure sweep rests on, exercised through `queueRetry`
    // rather than by inserting a row by hand: `interest_received` is addressed to
    // the shop's front desk and is *about* a diver, so `recipient_email` is
    // the desk and the two subject handles are the diver's. Without this,
    // deleting either `notificationSubjectEmail`/`notificationSubjectPhone`
    // call from the insert broke nothing in the suite.
    const { db, shop } = ctx;
    await sendNotification(
      db,
      {
        kind: "interest_received",
        interestId: "00000000-0000-4000-8000-00000000c001",
        shopId: shop.id,
        to: "front-desk@example.invalid",
        locale: "en-US",
        shopName: "Blue Mantis Divers",
        courseTitle: "Open Water",
        inquirerName: "Elena Marsh",
        inquirerEmail: "elena@example.invalid",
        inquirerPhone: "+1 305 555 0134",
      } as Notification,
      failsRetryably,
    );

    const [queued] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(queued?.recipientEmail).toBe("front-desk@example.invalid");
    expect(queued?.subjectEmail).toBe("elena@example.invalid");
    expect(queued?.subjectPhone).toBe("+1 305 555 0134");

    // And a row that finishes drops all of them, because nothing prunes this
    // table — a `sent` row that kept a diver's number would keep it forever.
    await drainNotificationRetries(db, {
      provider: {
        async send() {
          return { status: "sent", providerMessageId: "m1" };
        },
      },
      now: new Date(nowMs() + 60 * 60_000),
    });
    const [drained] = await db
      .select()
      .from(notificationSendQueue)
      .where(eq(notificationSendQueue.shopId, shop.id));
    expect(drained).toMatchObject({
      status: "sent",
      payloadSealed: null,
      recipientEmail: null,
      subjectEmail: null,
      subjectPhone: null,
    });
  });

  it("still delivers the working link a sealed retry was queued with", async () => {
    const { db, shop } = ctx;
    await sendNotification(db, linkBearing(shop.id, "email_verification"), failsRetryably);
    await db
      .update(notificationSendQueue)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(notificationSendQueue.shopId, shop.id));

    const sent: Notification[] = [];
    await expect(
      drainNotificationRetries(db, {
        provider: {
          async send(notification) {
            sent.push(notification);
            return { status: "sent", providerMessageId: "sealed-retry" };
          },
        },
      }),
    ).resolves.toMatchObject({ sent: 1 });
    // Sealing is not redaction: the same message comes back, token and all, or the retry opens nothing.
    expect(sent[0]).toMatchObject({ kind: "address_confirmation", confirmUrl: expect.any(String) });
    expect(JSON.stringify(sent[0])).toContain(TOKEN);
  });
});

describe("resend language (docs ADR 20260731-per-person-notification-locale)", () => {
  function capturingProvider() {
    const sent: Notification[] = [];
    const provider: NotificationProvider = {
      async send(notification) {
        sent.push(notification);
        return { status: "sent", providerMessageId: "em_resend" };
      },
    };
    return { sent, provider };
  }

  it("writes a staff-triggered resend in the diver's language, not the staff member's", async () => {
    // Staff press "resend" from the notifications dashboard, so the request's
    // own Accept-Language belongs to *them*. The mail still lands in the
    // diver's inbox, so it follows what the diver told us on their own booking.
    const { db, shop, booking } = await seededBooking();
    await db.update(shops).set({ defaultLocale: "es-ES" }).where(eq(shops.id, shop.id));
    await db
      .update(peopleWithRemoved)
      .set({ locale: "en-US" })
      .where(eq(peopleWithRemoved.email, "nora@example.com"));

    const { sent, provider } = capturingProvider();
    await retryBookingConfirmation(db, shop.id, booking.bookingId, provider);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "booking_confirmation", locale: "en-US" });
  });

  it("falls back to the shop's locale for a diver DiveDay has never heard from", async () => {
    const { db, shop, booking } = await seededBooking();
    await db.update(shops).set({ defaultLocale: "es-ES" }).where(eq(shops.id, shop.id));
    await db
      .update(peopleWithRemoved)
      .set({ locale: null })
      .where(eq(peopleWithRemoved.email, "nora@example.com"));

    const { sent, provider } = capturingProvider();
    await retryBookingConfirmation(db, shop.id, booking.bookingId, provider);
    expect(sent[0]).toMatchObject({ locale: "es-ES" });
  });
});
