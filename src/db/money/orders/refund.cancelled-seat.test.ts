import { describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import { listUnfinished } from "@/db/platform/unfinished";
import { dbNowPlus, fileScopedShopContext } from "@/test/db";
import { setBookingPayment } from "@/test/seat-payment";
import { createOrder, refundOrder } from "../orders";
import {
  connectedShop,
  fakeInvoicing,
  invoiceIdOf,
  lineItems,
  markOrderPaidByInvoiceId,
  orderContextFor,
} from "../orders.test-support";

const orderContext = orderContextFor(fileScopedShopContext());

const DAY_MS = 24 * 60 * 60 * 1000;

describe("an order paid after its seat was canceled", () => {
  it.each([
    ["the minute it arrives", null],
    ["a day later", DAY_MS],
  ])(
    "lets the desk press Refund on the order the hold names, %s, and clears the hold",
    async (_when, laterMs) => {
      const { db, shop, entry, staff } = await orderContext({ fresh: true });
      await connectedShop(db, shop.id);
      const bookingId = entry.booking.id;
      await setBookingPayment(db, {
        shopId: shop.id,
        bookingId,
        status: "unpaid",
        currency: "usd",
      });
      const created = await createOrder(
        db,
        {
          shopId: shop.id,
          personId: entry.person.id,
          createdByPersonId: staff,
          bookingId,
          lineItems,
        },
        fakeInvoicing(),
      );
      if (!created.ok) throw new Error("expected order creation to succeed");
      expect((await cancelBooking(db, shop.id, bookingId)).ok).toBe(true);

      await markOrderPaidByInvoiceId(db, invoiceIdOf(created.order), created.order.totalCents);
      const [hold] = await listUnfinished(db, shop.id, "payment_operation");
      expect(hold?.paidAfterCancel).not.toBeNull();

      const staleBefore = laterMs === null ? undefined : await dbNowPlus(db, laterMs);
      const refunded = await refundOrder(db, shop.id, created.order.id, fakeInvoicing(), {
        staleBefore,
      });
      expect(refunded.status).toBe("refunded");
      expect(await listUnfinished(db, shop.id, "payment_operation")).toEqual([]);
    },
  );
});
