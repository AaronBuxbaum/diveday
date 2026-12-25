import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import {
  expirePendingCheckoutsForBooking,
  getLatestCheckoutForBooking,
  settledPartyPayment,
} from "@/db/money/checkouts/reads";
import { retirePendingCheckoutIfRepriced } from "@/db/money/checkouts/reprice";
import { markCheckoutPaidBySessionId, recheckCollectionReview } from "@/db/money/checkouts/settle";
import { startBookingCheckout } from "@/db/money/checkouts/start";
import {
  listSeatPaymentsForExport,
  seatLedgerEntries,
  seatPaymentsByIds,
} from "@/db/money/seat-payments";
import { recordSeedTips, startTipCheckout } from "@/db/money/tips";
import { shops } from "@/db/schema";
import { fakeCheckout, fakePromotions } from "@/test/fakes";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import { openSeatCheckout } from "@/test/seat-checkout";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { ACCOUNT, connect, PRICE } from "./money-rows";

async function seat(db: AppDb, a: ShopA, name: string) {
  const diver = await insertPerson(db, a.shopId, {
    fullName: name,
    email: `${randomUUID()}@example.com`,
  });
  const trip = await insertTrip(db, a.shopId, { title: `${name} reef`, priceCents: PRICE });
  const booking = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  return { personId: diver.id, tripId: trip.id, bookingId: booking.id };
}

async function checkoutFor(db: AppDb, a: ShopA, name: string, settledAt?: Date) {
  const seated = await seat(db, a, name);
  const sessionId = `cs_swept_${randomUUID()}`;
  const checkout = await openSeatCheckout(db, {
    shopId: a.shopId,
    tripId: seated.tripId,
    bookingIds: [seated.bookingId],
    cents: PRICE - 100,
    isDeposit: false,
    accountId: ACCOUNT,
    sessionId,
    paymentIntentId: `pi_${sessionId}`,
    settledAt,
  });
  return { ...seated, checkout, sessionId };
}

async function checkouts(db: AppDb, a: ShopA) {
  await connect(db, a);
  await db.update(shops).set({ tipsEnabled: true }).where(eq(shops.id, a.shopId));
  const paid = await checkoutFor(db, a, "Paid Diver", a.now);
  const [link] = await listSeatPaymentsForExport(db, a.shopId, { tripId: paid.tripId }, 1);
  if (!link) throw new Error("no checkout seat was written");
  return {
    unpaid: await seat(db, a, "Unpaid Diver"),
    paid: { ...paid, linkId: link.id },
    pending: await checkoutFor(db, a, "Pending Diver"),
  };
}

async function paidAfterClose(db: AppDb, a: ShopA) {
  await connect(db, a);
  const late = await checkoutFor(db, a, "Late Diver");
  await expirePendingCheckoutsForBooking(db, a.shopId, late.bookingId);
  await markCheckoutPaidBySessionId(db, { stripeSessionId: late.sessionId });
}

const urls = { successUrl: "https://example.com/done", cancelUrl: "https://example.com/back" };

export const MONEY_CHECKOUT_SCENES: readonly Scene[] = [
  scene(checkouts, ({ shopId }, { unpaid, paid, pending }, a) => [
    call(settledPartyPayment, shopId, paid.bookingId),
    call(getLatestCheckoutForBooking, shopId, paid.bookingId),
    call(seatLedgerEntries, shopId, { tripId: paid.tripId }),
    call(seatPaymentsByIds, shopId, [paid.linkId]),
    call(listSeatPaymentsForExport, shopId, { tripId: paid.tripId }, 50),
    call(expirePendingCheckoutsForBooking, shopId, pending.bookingId),
    call(retirePendingCheckoutIfRepriced, shopId, pending.checkout),
    call(
      startTipCheckout,
      { shopId, bookingId: paid.bookingId, amountCents: 2_000, lineDescription: "Tip", ...urls },
      fakeCheckout(),
    ),
    call(recordSeedTips, [
      {
        shopId,
        bookingId: unpaid.bookingId,
        tripId: unpaid.tripId,
        status: "completed",
        stripeAccountId: ACCOUNT,
        stripeSessionId: "cs_swept_tip",
        checkoutUrl: null,
        currency: "usd",
        amountCents: 2_000,
        expiresAt: a.startsAt,
        completedAt: a.now,
        createdAt: a.now,
      },
    ]),
    call(
      startBookingCheckout,
      {
        shopId,
        tripId: unpaid.tripId,
        bookingIds: [unpaid.bookingId],
        customerEmail: "unpaid@example.com",
        describeLine: () => "Reef dive",
        ...urls,
      },
      fakeCheckout(),
      fakePromotions(),
    ),
  ]),
  scene(paidAfterClose, ({ shopId }) => [
    call(recheckCollectionReview, shopId, "usd", fakeCheckout()),
  ]),
];
