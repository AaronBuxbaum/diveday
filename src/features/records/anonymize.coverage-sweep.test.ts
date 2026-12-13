import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { paymentEntries } from "@/db/money/payments";
import {
  bookingPaymentEvents,
  bookings,
  capabilities,
  deals,
  gearItems,
  gearReservations,
  importedPaymentHistory,
  interests,
  mediaDeletionAttempts,
  orderLineItems,
  orders,
  peopleWithRemoved,
  personRoles,
  priorGearAssignments,
  tripsWithDeleted,
  waiverDeliveries,
  waiverRecords,
  waiverTemplates,
} from "@/db/schema/index";
import { fileScopedShopContext } from "@/test/db";
import { insertTip, tipsOf } from "@/test/tips";
import { anonymizeDiver } from "./anonymize";

const fileCtx = fileScopedShopContext({ history: true });

/**
 * A managed storage origin, the shape `isManagedStorageUrl` accepts. A blob URL
 * on any other host is refused by `queueMediaDeletion` and queues nothing.
 */
const MANAGED_BLOB_HOST = "https://diveday-media.s3.us-east-1.amazonaws.com";

async function erasureFixtures() {
  const { db, shop } = fileCtx;
  const [owner] = await db
    .select({ id: peopleWithRemoved.id })
    .from(peopleWithRemoved)
    .innerJoin(personRoles, eq(personRoles.personId, peopleWithRemoved.id))
    .where(and(eq(peopleWithRemoved.shopId, shop.id), eq(personRoles.role, "owner")))
    .limit(1);
  if (!owner) throw new Error("expected the seeded owner");
  return { db, shop, owner };
}

/**
 * The six gaps the structural sweep found, each the same shape as
 * something the erasure was already doing one table over.
 *
 * They are written as one fixture because that is how they were found: a single
 * diver with a seat, a rental, an import and a release reaches all six, and
 * every one of them was invisible to a per-table case nobody thought to write.
 * `erasure-coverage.test.ts` is what makes the *next* one visible; these are
 * what fail if a statement below is deleted.
 */
describe("anonymizeDiver — what the coverage sweep found (issue #1607)", () => {
  it("takes the imported money trail, the rental words, and the bounce text", async () => {
    const { db, shop, owner } = await erasureFixtures();
    const [diver] = await db
      .insert(peopleWithRemoved)
      .values({ shopId: shop.id, fullName: "Kwame Mensah", email: "kwame@example.com" })
      .returning({ id: peopleWithRemoved.id });
    if (!diver) throw new Error("fixture insert failed");
    await db.insert(personRoles).values({ personId: diver.id, role: "diver" });

    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id))
      .orderBy(tripsWithDeleted.id)
      .limit(1);
    if (!trip) throw new Error("expected a seeded departure");
    const [booking] = await db
      .insert(bookings)
      .values({ bookedAs: "diver", shopId: shop.id, tripId: trip.id, personId: diver.id })
      .returning({ id: bookings.id });
    if (!booking) throw new Error("fixture insert failed");

    // 1. The prior system's payment trail, and the receipt document behind it.
    await db.insert(importedPaymentHistory).values({
      shopId: shop.id,
      personId: diver.id,
      occurredOn: "2026-02-11",
      direction: "payment",
      title: "Two-tank Molasses Reef — Kwame Mensah",
      statusLabel: "PAID",
      amountLabel: "$180.00",
      amountCents: 18000,
      currency: "usd",
      paymentReference: "ch_prior_1",
      receiptReference: "RCPT-4471",
      // A **managed** origin, deliberately: `queueMediaDeletion` refuses any
      // other host and returns null, so a `media.invalid` URL would have made
      // this fixture assert nothing about the one thing the new
      // `payment_receipt` kind exists for.
      receiptDocumentUrl: `${MANAGED_BLOB_HOST}/receipts/kwame.pdf`,
      sourceLabel: "Reef Runner POS",
      sourceReference: "ORD-9912",
      stripeReference: "in_prior_1",
      dedupeKey: "ORD-9912",
      importedAt: new Date("2026-02-12T00:00:00.000Z"),
    });

    // 2. The imported rental history beside it.
    const [unit] = await db
      .insert(gearItems)
      .values({ shopId: shop.id, kind: "bcd", label: "BCD 07" })
      .returning({ id: gearItems.id });
    if (!unit) throw new Error("fixture insert failed");
    await db.insert(priorGearAssignments).values({
      shopId: shop.id,
      personId: diver.id,
      gearItemId: unit.id,
      assignedFrom: "2026-02-11",
      assignedUntil: "2026-02-11",
      statusLabel: "RETURNED",
      sourceReference: "RENT-221",
      note: "Kwame prefers the larger size",
      dedupeKey: "RENT-221",
      importedAt: new Date("2026-02-12T00:00:00.000Z"),
    });

    // 3. Staff prose about how a unit came home, on both holder shapes.
    await db.insert(gearReservations).values([
      {
        shopId: shop.id,
        gearItemId: unit.id,
        personId: diver.id,
        reservedFrom: "2026-03-01",
        reservedUntil: "2026-03-02",
        returnedAt: new Date("2026-03-02T18:00:00.000Z"),
        returnNote: "Kwame said the strap tore on the ladder",
      },
      {
        shopId: shop.id,
        gearItemId: unit.id,
        bookingId: booking.id,
        reservedFrom: "2026-03-05",
        reservedUntil: "2026-03-06",
        returnedAt: new Date("2026-03-06T18:00:00.000Z"),
        returnNote: "returned wet, Kwame apologized",
      },
    ]);

    // 4. The payment note, on the row and in the append-only trail behind it.
    await db.insert(bookingPaymentEvents).values(
      paymentEntries({
        shopId: shop.id,
        bookingId: booking.id,
        status: "paid",
        amountCents: 18000,
        currency: "usd",
        note: "Kwame paid cash at the counter",
      }),
    );
    await db.insert(bookingPaymentEvents).values({
      shopId: shop.id,
      bookingId: booking.id,
      status: "paid",
      amountCents: 18000,
      currency: "usd",
      operation: "manual_mark",
      note: "Kwame paid cash at the counter",
      occurredAt: new Date("2026-03-01T12:00:00.000Z"),
    });

    // 5. The address a last-minute deal was sent to.
    const [promo] = await db
      .insert(deals)
      .values({
        shopId: shop.id,
        tripId: trip.id,
        maxRedemptions: 10,
        discountPercent: 20,
        code: "LASTCALL20",
        expiresAt: new Date("2099-01-01T00:00:00.000Z"),
      })
      .returning({ id: deals.id });
    if (!promo) throw new Error("fixture insert failed");
    // The deal went out as a departure row copied from the diver's anytime interest,
    // with a way out of the list.
    const [anytime] = await db
      .insert(interests)
      .values({ shopId: shop.id, scope: "anytime", askedBy: "diver", personId: diver.id })
      .returning({ id: interests.id });
    if (!anytime) throw new Error("fixture insert failed");
    await db.insert(interests).values({
      shopId: shop.id,
      scope: "departure",
      askedBy: "shop",
      tripId: trip.id,
      personId: diver.id,
      parentInterestId: anytime.id,
      partySize: 1,
      promoId: promo.id,
      offeredAt: new Date("2026-03-01T12:00:00.000Z"),
    });
    await db.insert(capabilities).values({
      purpose: "interest_unsubscribe",
      shopId: shop.id,
      interestId: anytime.id,
      tokenHash: "kwame-token-hash",
    });

    // 6. A staff-typed invoice line, and the hosted pages Stripe mints.
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: diver.id,
        createdByPersonId: owner.id,
        currency: "usd",
        totalCents: 18000,
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_test",
        stripeInvoiceId: "in_test",
        description: "Split with Kwame Mensah's buddy this trip",
        hostedInvoiceUrl: "https://invoice.stripe.com/hosted/kwame",
        invoicePdfUrl: "https://invoice.stripe.com/pdf/kwame",
      })
      .returning({ id: orders.id });
    if (!order) throw new Error("fixture insert failed");
    await db.insert(orderLineItems).values({
      shopId: shop.id,
      orderId: order.id,
      description: "Two tanks for Kwame Mensah",
      unitAmountCents: 18000,
    });
    const tipRow = await insertTip(db, {
      shopId: shop.id,
      bookingId: booking.id,
      stripeAccountId: "acct_test",
      stripeSessionId: "cs_test",
      currency: "usd",
      amountCents: 2000,
      checkoutUrl: "https://checkout.stripe.com/c/pay/cs_test",
    });

    // 7. The provider's own words for a bounce, on the release and per channel.
    const [template] = await db
      .select({ id: waiverTemplates.id })
      .from(waiverTemplates)
      .where(eq(waiverTemplates.shopId, shop.id))
      .orderBy(waiverTemplates.id)
      .limit(1);
    if (!template) throw new Error("expected a seeded waiver template");
    const [record] = await db
      .insert(waiverRecords)
      .values({
        shopId: shop.id,
        personId: diver.id,
        templateId: template.id,
        templateTitle: "Liability release",
        templateVersion: 1,
        templateBody: "the text as it stood",
        deliveryError: "550 5.1.1 <kwame@example.com>: recipient rejected",
      })
      .returning({ id: waiverRecords.id });
    if (!record) throw new Error("fixture insert failed");
    await db.insert(waiverDeliveries).values({
      shopId: shop.id,
      waiverRecordId: record.id,
      channel: "email",
      status: "failed",
      detail: "550 5.1.1 <kwame@example.com>: recipient rejected",
      attemptedAt: new Date("2026-03-01T12:00:00.000Z"),
    });

    const erased = await anonymizeDiver(db, {
      shopId: shop.id,
      personId: diver.id,
      actorPersonId: owner.id,
    });
    expect(erased.ok).toBe(true);

    // The money the shop counts survives; every word about who paid it goes.
    const [payment] = await db
      .select()
      .from(importedPaymentHistory)
      .where(eq(importedPaymentHistory.personId, diver.id));
    expect(payment?.amountCents).toBe(18000);
    expect(payment?.currency).toBe("usd");
    expect(payment?.title).toBeNull();
    expect(payment?.statusLabel).toBeNull();
    expect(payment?.amountLabel).toBeNull();
    expect(payment?.paymentReference).toBeNull();
    expect(payment?.receiptReference).toBeNull();
    expect(payment?.receiptDocumentUrl).toBeNull();
    expect(payment?.sourceLabel).toBeNull();
    expect(payment?.sourceReference).toBeNull();
    expect(payment?.stripeReference).toBeNull();
    expect(payment?.dedupeKey).not.toBe("ORD-9912");

    const [assignment] = await db
      .select()
      .from(priorGearAssignments)
      .where(eq(priorGearAssignments.personId, diver.id));
    expect(assignment?.note).toBeNull();
    expect(assignment?.statusLabel).toBeNull();
    expect(assignment?.sourceReference).toBeNull();
    expect(assignment?.dedupeKey).not.toBe("RENT-221");

    // Both holder shapes: the reservation and its window stay, the prose goes.
    const reservations = await db
      .select()
      .from(gearReservations)
      .where(eq(gearReservations.gearItemId, unit.id));
    expect(reservations).toHaveLength(2);
    expect(reservations.map((row) => row.returnNote)).toEqual([null, null]);

    const [event] = await db
      .select()
      .from(bookingPaymentEvents)
      .where(eq(bookingPaymentEvents.bookingId, booking.id));
    expect(event?.note).toBeNull();
    expect(event?.amountCents).toBe(18000);

    // The deal's departure row and the list interest it came from go whole, and the
    // token that named the interest goes first.
    expect(await db.select().from(interests).where(eq(interests.personId, diver.id))).toEqual([]);
    expect(
      await db.select().from(capabilities).where(eq(capabilities.tokenHash, "kwame-token-hash")),
    ).toEqual([]);

    const [waiver] = await db.select().from(waiverRecords).where(eq(waiverRecords.id, record.id));
    expect(waiver?.deliveryError).toBeNull();
    const [delivery] = await db
      .select()
      .from(waiverDeliveries)
      .where(eq(waiverDeliveries.waiverRecordId, record.id));
    expect(delivery?.detail).toBeNull();
    expect(delivery?.status).toBe("failed");

    // Staff free text on the invoice form, which the export bundles already
    // exclude as third-party-naming.
    const [erasedOrder] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(erasedOrder?.description).toBeNull();
    expect(erasedOrder?.hostedInvoiceUrl).toBeNull();
    const [line] = await db
      .select()
      .from(orderLineItems)
      .where(eq(orderLineItems.orderId, order.id));
    expect(line?.description).toBe("[redacted]");
    expect(line?.unitAmountCents).toBe(18000);

    // The hosted tip page renders the address it was minted with.
    const tip = (await tipsOf(db, shop.id)).find((row) => row.id === tipRow.id);
    expect(tip?.checkoutUrl).toBeNull();
    expect(tip?.totalCents).toBe(2000);

    // The receipt document itself, retired through the same durable ledger
    // every other blob deletion uses rather than a second mechanism.
    const queued = await db
      .select()
      .from(mediaDeletionAttempts)
      .where(
        and(
          eq(mediaDeletionAttempts.shopId, shop.id),
          eq(mediaDeletionAttempts.kind, "payment_receipt"),
        ),
      );
    expect(queued.map((row) => row.url)).toEqual([`${MANAGED_BLOB_HOST}/receipts/kwame.pdf`]);
    expect(queued.every((row) => row.status === "failed" && row.purgeVersions)).toBe(true);
  });
});
