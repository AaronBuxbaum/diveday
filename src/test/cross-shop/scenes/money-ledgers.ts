import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { setBookingPaymentIfNotFinal, setSeatSource } from "@/db/money/payments";
import { queueBookingRefundOnShopCancellation } from "@/db/money/refunds";
import { seatAfter } from "@/db/money/seat-sources";
import {
  demoShopBillingAddress,
  getShopCurrency,
  getShopStripeAccount,
  upsertShopStripeAccount,
} from "@/db/money/stripe-accounts";
import { currentTripCreditCoverage, tripCreditBalance } from "@/db/money/trip-credit-ledger";
import { resetReturnedTripCreditForReopenedBooking } from "@/db/money/trip-credit-release";
import { bookings, shops, tripCreditEntries, tripsWithDeleted } from "@/db/schema";
import { calledOffColumns } from "@/test/called-off";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";
import { ACCOUNT, connect, PRICE, seatWithOpenOrder, showAsDemo } from "./money-rows";

async function creditSeat(db: AppDb, a: ShopA) {
  const seat = await seatWithOpenOrder(db, a);
  const redeemId = randomUUID();
  const entry = {
    shopId: a.shopId,
    personId: seat.personId,
    currency: "usd" as const,
    actorPersonId: a.staffId,
  };
  await db.insert(tripCreditEntries).values([
    { ...entry, id: randomUUID(), kind: "grant", reason: "goodwill", amountCents: PRICE * 2 },
    { ...entry, id: redeemId, kind: "redeem", bookingId: seat.bookingId, amountCents: PRICE },
  ]);
  await setSeatSource(db, {
    shopId: a.shopId,
    bookingId: seat.bookingId,
    source: { from: "trip_credit" },
    status: "paid",
    currency: "usd",
    provider: "trip_credit",
    providerRef: redeemId,
  });
  return seat;
}

export const MONEY_LEDGER_SCENES: readonly Scene[] = [
  scene(
    async (db, _a, b) => {
      await db.execute(sql`set local session_replication_role = replica`);
      await db.update(shops).set({ currency: "eur" }).where(eq(shops.id, b.shopId));
    },
    ({ shopId }) => [call(getShopCurrency, shopId)],
  ),
  scene(creditSeat, ({ shopId }, seat) => [
    call(tripCreditBalance, shopId, seat.personId, "usd"),
    call(currentTripCreditCoverage, shopId, seat.bookingId),
  ]),
  scene(
    async (db, a) => {
      const seat = await creditSeat(db, a);
      const trips = db
        .select({ id: bookings.tripId })
        .from(bookings)
        .where(eq(bookings.id, seat.bookingId));
      await db
        .update(tripsWithDeleted)
        .set(calledOffColumns(a.now))
        .where(inArray(tripsWithDeleted.id, trips));
      return seat;
    },
    ({ shopId }, { bookingId }) => [
      call(queueBookingRefundOnShopCancellation, { shopId, bookingId }),
    ],
  ),
  scene(
    async (db, a) => {
      const seat = await seatWithOpenOrder(db, a);
      await setSeatSource(db, {
        shopId: a.shopId,
        bookingId: seat.bookingId,
        source: { from: "trip_credit" },
        status: "unpaid",
        currency: "usd",
        provider: "trip_credit_returned",
        providerRef: null,
      });
      return seat;
    },
    ({ shopId }, seat) => [call(resetReturnedTripCreditForReopenedBooking, shopId, seat.bookingId)],
  ),
  scene(
    async (db, a) => {
      const seat = await seatWithOpenOrder(db, a);
      await setSeatSource(db, {
        shopId: a.shopId,
        bookingId: seat.bookingId,
        source: { from: { orderId: seat.orderId }, holds: PRICE },
        status: "paid",
        currency: "usd",
        provider: "stripe",
        providerRef: "in_swept_open",
      });
      return seat;
    },
    ({ shopId }, seat) => [
      call(
        seatAfter,
        { shopId, bookingId: seat.bookingId },
        { from: { orderId: seat.orderId }, tookBack: 0 },
        "paid",
      ),
      call(setBookingPaymentIfNotFinal, {
        shopId,
        bookingId: seat.bookingId,
        status: "partly_refunded",
        amountCents: 100,
        currency: "usd",
        receiptSource: { orderId: seat.orderId },
        provider: "stripe",
        providerRef: "in_swept_open",
        operation: "order_settled",
      }),
    ],
  ),
  scene(
    async (db, a) => {
      await connect(db, a);
      await showAsDemo(db, a);
      await db
        .update(shops)
        .set({
          addressStreet: "1 Ledger Quay",
          addressLocality: "Quillport",
          addressRegion: "FL",
          addressPostalCode: "33037",
          addressCountry: "US",
        })
        .where(eq(shops.id, a.shopId));
    },
    ({ shopId }) => [
      call(demoShopBillingAddress, shopId),
      call(getShopStripeAccount, shopId),
      call(upsertShopStripeAccount, shopId, ACCOUNT),
    ],
  ),
];
