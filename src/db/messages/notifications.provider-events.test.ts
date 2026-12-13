import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createBooking } from "@/db/bookings/bookings";
import {
  bookings,
  notificationDeliveries,
  peopleWithRemoved,
  shops,
  waiverRecords,
  waiverTemplates,
} from "@/db/schema";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { applyProviderEmailEvent, listNotificationDeliveryIssues } from "./notification-deliveries";
import { recordNotificationDelivery } from "./notifications";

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

describe("provider-reported delivery events", () => {
  async function sentConfirmation(providerMessageId = "resend-message-id") {
    const { db, shop, trip, booking } = await seededBooking();
    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.bookingId,
      kind: "booking_confirmation",
      delivery: { status: "sent", providerMessageId },
    });
    return { db, shop, trip, booking, providerMessageId };
  }

  async function independentWaiverDelivery(providerMessageId = "waiver-message-id") {
    const { db, shop, booking } = await seededBooking();
    const [bookingRow] = await db
      .select({ personId: bookings.personId })
      .from(bookings)
      .where(eq(bookings.id, booking.bookingId))
      .limit(1);
    if (!bookingRow) throw new Error("booking row missing");
    const [template] = await db
      .select()
      .from(waiverTemplates)
      .where(eq(waiverTemplates.shopId, shop.id))
      .limit(1);
    if (!template) throw new Error("waiver template missing");
    const [record] = await db
      .insert(waiverRecords)
      .values({
        shopId: shop.id,
        bookingId: null,
        personId: bookingRow.personId,
        templateId: template.id,
        templateTitle: template.title,
        templateVersion: template.version,
        templateBody: template.body,
        deliveryProviderMessageId: providerMessageId,
      })
      .returning({ id: waiverRecords.id });
    if (!record) throw new Error("waiver record insert failed");
    return { db, shop, booking, providerMessageId, recordId: record.id };
  }

  it("raises a bounce as a staff issue even though the send itself succeeded", async () => {
    const { db, shop, booking, providerMessageId } = await sentConfirmation();

    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "bounced",
        detail: "mailbox unavailable",
        occurredAt: new Date("2026-07-24T18:00:00.000Z"),
      }),
    ).resolves.toBe("applied");

    const issues = await listNotificationDeliveryIssues(db, shop.id);
    expect(issues).toMatchObject([
      {
        delivery: {
          status: "sent",
          providerStatus: "bounced",
          providerDetail: "mailbox unavailable",
        },
        booking: { id: booking.bookingId },
      },
    ]);
  });

  it("leaves a delivered message off the issue list", async () => {
    const { db, shop, providerMessageId } = await sentConfirmation();
    await applyProviderEmailEvent(db, {
      providerMessageId,
      status: "delivered",
      detail: null,
      occurredAt: new Date("2026-07-24T18:00:00.000Z"),
    });

    await expect(listNotificationDeliveryIssues(db, shop.id)).resolves.toEqual([]);
  });

  it("drops an out-of-order event rather than overwriting a newer outcome", async () => {
    const { db, shop, providerMessageId } = await sentConfirmation();
    await applyProviderEmailEvent(db, {
      providerMessageId,
      status: "bounced",
      detail: "mailbox unavailable",
      occurredAt: new Date("2026-07-24T18:00:00.000Z"),
    });

    // Webhook delivery is at-least-once and unordered: the earlier "we sent it"
    // event can easily arrive after the later bounce.
    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "sent",
        detail: null,
        occurredAt: new Date("2026-07-24T17:00:00.000Z"),
      }),
    ).resolves.toBe("stale");

    const issues = await listNotificationDeliveryIssues(db, shop.id);
    expect(issues[0]?.delivery.providerStatus).toBe("bounced");
  });

  // Seen in production: a complaint recorded against the mailbox simulator
  // read `delivered` on the row minutes later, so it never reached the shop's
  // email-issue list. SES publishes *both* events for the same message — a
  // complaint is by definition delivered first — and the delivery notification
  // carried the later timestamp, so the chronological guard alone let it win.
  it("keeps a complaint when the delivery event for the same message arrives after it", async () => {
    const { db, shop, providerMessageId } = await sentConfirmation();
    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "complained",
        detail: "abuse",
        occurredAt: new Date("2026-07-24T18:00:00.000Z"),
      }),
    ).resolves.toBe("applied");

    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "delivered",
        detail: null,
        occurredAt: new Date("2026-07-24T18:00:01.000Z"),
      }),
    ).resolves.toBe("stale");

    const issues = await listNotificationDeliveryIssues(db, shop.id);
    expect(issues[0]?.delivery).toMatchObject({
      providerStatus: "complained",
      providerDetail: "abuse",
    });
  });

  // The same rule for the other verdict a shop must chase, and for the softer
  // status that most plausibly follows one: a suppression is the *consequence*
  // of the bounce, never a correction of it.
  it("keeps a bounce when a later suppressed event follows it", async () => {
    const { db, shop, providerMessageId } = await sentConfirmation();
    await applyProviderEmailEvent(db, {
      providerMessageId,
      status: "bounced",
      detail: "mailbox unavailable",
      occurredAt: new Date("2026-07-24T18:00:00.000Z"),
    });

    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "suppressed",
        detail: null,
        occurredAt: new Date("2026-07-24T19:00:00.000Z"),
      }),
    ).resolves.toBe("stale");

    const issues = await listNotificationDeliveryIssues(db, shop.id);
    expect(issues[0]?.delivery.providerStatus).toBe("bounced");
  });

  // The narrowing must not reach two verdicts that are both actionable: those
  // still resolve by timestamp, so a bounce followed by a complaint on the same
  // message records the complaint.
  it("still lets one actionable verdict follow another in timestamp order", async () => {
    const { db, shop, providerMessageId } = await sentConfirmation();
    await applyProviderEmailEvent(db, {
      providerMessageId,
      status: "bounced",
      detail: "mailbox unavailable",
      occurredAt: new Date("2026-07-24T18:00:00.000Z"),
    });

    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "complained",
        detail: "abuse",
        occurredAt: new Date("2026-07-24T19:00:00.000Z"),
      }),
    ).resolves.toBe("applied");

    const issues = await listNotificationDeliveryIssues(db, shop.id);
    expect(issues[0]?.delivery.providerStatus).toBe("complained");
  });

  it("drops a late-arriving delivered-then-bounced event as stale, keeping the newer status", async () => {
    const { db, shop, providerMessageId } = await sentConfirmation();
    await applyProviderEmailEvent(db, {
      providerMessageId,
      status: "delivered",
      detail: null,
      occurredAt: new Date("2026-07-24T18:00:00.000Z"),
    });

    // A concurrent webhook delivery for the earlier bounce lands after the
    // later "delivered" event was already applied; the conditional update
    // must reject it rather than let the older event win the race.
    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "bounced",
        detail: "mailbox unavailable",
        occurredAt: new Date("2026-07-24T17:00:00.000Z"),
      }),
    ).resolves.toBe("stale");

    const issues = await listNotificationDeliveryIssues(db, shop.id);
    expect(issues).toEqual([]);
    const [delivery] = await db
      .select({ providerStatus: notificationDeliveries.providerStatus })
      .from(notificationDeliveries)
      .where(eq(notificationDeliveries.providerMessageId, providerMessageId));
    expect(delivery?.providerStatus).toBe("delivered");
  });

  it("reports an unknown message id without failing, so the webhook caller stops retrying", async () => {
    const { db } = await sentConfirmation();
    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId: "a-message-we-never-sent",
        status: "delivered",
        detail: null,
        occurredAt: new Date("2026-07-24T18:00:00.000Z"),
      }),
    ).resolves.toBe("unknown_message");
  });

  it("reports stale for out-of-order duplicate events on independent waivers", async () => {
    const { db, recordId, providerMessageId } = await independentWaiverDelivery();
    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "delivered",
        detail: null,
        occurredAt: new Date("2026-07-24T18:00:00.000Z"),
      }),
    ).resolves.toBe("applied");
    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        status: "bounced",
        detail: "mailbox unavailable",
        occurredAt: new Date("2026-07-24T17:00:00.000Z"),
      }),
    ).resolves.toBe("stale");
    const [record] = await db
      .select({ status: waiverRecords.deliveryProviderStatus })
      .from(waiverRecords)
      .where(eq(waiverRecords.id, recordId));
    expect(record?.status).toBe("delivered");
  });

  it("scopes independent-waiver provider events to the given shop", async () => {
    const providerMessageId = "shared-provider-message-id";
    const { db, shop } = await independentWaiverDelivery(providerMessageId);
    const [otherShop] = await db
      .insert(shops)
      .values({ name: "Other Shop", slug: "other-shop-provider-scope", timezone: "UTC" })
      .returning();
    if (!otherShop) throw new Error("second shop insert failed");
    const [otherPerson] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: otherShop.id, fullName: "Other Diver" })
      .returning();
    if (!otherPerson) throw new Error("second shop person insert failed");
    const [otherTemplate] = await db
      .insert(waiverTemplates)
      .values({
        shopId: otherShop.id,
        title: "Other waiver",
        body: "Other waiver template body.",
        version: 1,
      })
      .returning();
    if (!otherTemplate) throw new Error("second shop template insert failed");
    const [otherRecord] = await db
      .insert(waiverRecords)
      .values({
        shopId: otherShop.id,
        bookingId: null,
        personId: otherPerson.id,
        templateId: otherTemplate.id,
        templateTitle: otherTemplate.title,
        templateVersion: otherTemplate.version,
        templateBody: otherTemplate.body,
        deliveryProviderMessageId: providerMessageId,
      })
      .returning({ id: waiverRecords.id });
    if (!otherRecord) throw new Error("second shop waiver insert failed");

    await expect(
      applyProviderEmailEvent(db, {
        providerMessageId,
        shopId: shop.id,
        status: "bounced",
        detail: "mailbox unavailable",
        occurredAt: new Date("2026-07-24T18:00:00.000Z"),
      }),
    ).resolves.toBe("applied");

    const [updatedOwn] = await db
      .select({ status: waiverRecords.deliveryProviderStatus })
      .from(waiverRecords)
      .where(
        and(
          eq(waiverRecords.shopId, shop.id),
          eq(waiverRecords.deliveryProviderMessageId, providerMessageId),
        ),
      );
    const [updatedOther] = await db
      .select({ status: waiverRecords.deliveryProviderStatus })
      .from(waiverRecords)
      .where(eq(waiverRecords.id, otherRecord.id));
    expect(updatedOwn?.status).toBe("bounced");
    expect(updatedOther?.status).toBeNull();
  });

  it("clears the old bounce when staff re-send the same notification", async () => {
    const { db, shop, booking, providerMessageId } = await sentConfirmation();
    await applyProviderEmailEvent(db, {
      providerMessageId,
      status: "bounced",
      detail: "mailbox unavailable",
      occurredAt: new Date("2026-07-24T18:00:00.000Z"),
    });

    await recordNotificationDelivery(db, {
      shopId: shop.id,
      bookingId: booking.bookingId,
      kind: "booking_confirmation",
      delivery: { status: "sent", providerMessageId: "a-fresh-message-id" },
    });

    // The replacement message has its own provider story; the previous
    // message's bounce must not be shown against it.
    await expect(listNotificationDeliveryIssues(db, shop.id)).resolves.toEqual([]);
  });
});
