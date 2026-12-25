import { eq } from "drizzle-orm";
import { recordCollectionBalance } from "@/db/money/collection-ledger";
import {
  commitCounterPaymentHold,
  holdCounterPayment,
  pendingCounterPayment,
  recordHeldCounterPayment,
} from "@/db/money/counter-payment-hold";
import { recordCounterOrder, recordDemoPaymentOnOpenOrder } from "@/db/money/orders/counter";
import { createOrder } from "@/db/money/orders/create";
import { openOrdersForBookings, searchOrderableCustomers } from "@/db/money/orders/customers";
import {
  countOpenOrdersBySeat,
  countOpenTripOrders,
  countTripOrders,
} from "@/db/money/orders/list";
import { createDiverPackageOrder } from "@/db/money/orders/packages";
import { refreshOrderStatus, voidOrder } from "@/db/money/orders/settle";
import { recordPackageGift } from "@/db/money/package-gifts";
import { startPaymentOperation } from "@/db/money/payment-operations";
import { divePackages, shops } from "@/db/schema";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { call, type Scene, scene } from "../scene";
import { PRICE, seatWithOpenOrder, showAsDemo, voidingInvoices } from "./money-rows";

export const MONEY_ORDER_SCENES: readonly Scene[] = [
  scene(seatWithOpenOrder, ({ shopId, staffId, now }, seat) => [
    call(openOrdersForBookings, shopId, [seat.bookingId]),
    call(countOpenTripOrders, shopId, seat.tripId),
    call(countOpenOrdersBySeat, shopId, [seat.bookingId]),
    call(countTripOrders, shopId, seat.tripId, "open"),
    call(searchOrderableCustomers, shopId, "Quillfeather"),
    call(refreshOrderStatus, shopId, seat.orderId, voidingInvoices()),
    call(voidOrder, shopId, seat.orderId, voidingInvoices()),
    call(recordCollectionBalance, {
      shopId,
      sourceType: "order",
      sourceId: seat.orderId,
      currency: "usd",
      method: "cash",
      balanceCents: PRICE,
      evidence: {},
    }),
    call(
      createOrder,
      {
        shopId,
        personId: seat.personId,
        createdByPersonId: staffId,
        lineItems: [{ kind: "other", description: "Tank fill", quantity: 1, unitAmountCents: 900 }],
      },
      voidingInvoices(),
    ),
    call(recordCounterOrder, {
      shopId,
      personId: seat.personId,
      createdByPersonId: staffId,
      collection: "cash",
      lineItems: [{ kind: "other", description: "Tank fill", quantity: 1, unitAmountCents: 900 }],
    }),
    call(holdCounterPayment, {
      shopId,
      orderId: seat.orderId,
      actorPersonId: staffId,
      collection: "cash",
      now,
    }),
    call(startPaymentOperation, { shopId, kind: "refund", bookingId: seat.bookingId }),
    call(recordPackageGift, {
      shopId,
      orderId: seat.orderId,
      recipient: {
        fullName: "Gift Diver",
        email: "gift-diver@example.com",
        sendOn: calendarDateInTimezone(now, "UTC"),
      },
    }),
  ]),
  scene(
    async (db, a) => {
      const seat = await seatWithOpenOrder(db, a);
      const hold = await holdCounterPayment(db, {
        shopId: a.shopId,
        orderId: seat.orderId,
        actorPersonId: a.staffId,
        collection: "cash",
        now: a.now,
      });
      if (!hold) throw new Error("no counter payment hold");
      await showAsDemo(db, a);
      return { ...seat, heldId: hold.id };
    },
    ({ shopId, staffId, now }, seat) => [
      call(pendingCounterPayment, shopId, seat.orderId),
      call(commitCounterPaymentHold, { shopId, heldId: seat.heldId, now }),
      call(recordHeldCounterPayment, {
        shopId,
        actorPersonId: staffId,
        payload: {
          kind: "counter_payment",
          orderId: seat.orderId,
          collection: "cash",
          heldAt: now.toISOString(),
        },
      }),
      call(recordDemoPaymentOnOpenOrder, {
        shopId,
        orderId: seat.orderId,
        actorPersonId: staffId,
        collection: "cash",
      }),
    ],
  ),
  scene(
    async (db, a) => {
      await seatWithOpenOrder(db, a);
      await db.update(shops).set({ divePackagesEnabled: true }).where(eq(shops.id, a.shopId));
      await db
        .update(divePackages)
        .set({ deletedAt: null, validUntil: null })
        .where(eq(divePackages.id, a.packageId));
    },
    ({ shopId }, _arranged, a) => [
      call(
        createDiverPackageOrder,
        {
          shopId,
          packageId: a.packageId,
          fullName: "Package Buyer",
          email: "package-buyer@example.com",
          lineDescription: "Ten dives",
        },
        voidingInvoices(),
      ),
    ],
  ),
];
