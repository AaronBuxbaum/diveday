import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import { listUnfinished } from "@/db/platform/unfinished";
import { activityEvents, paymentOperationIntents } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import { fileScopedShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import {
  markReconciliationHoldHandled,
  REFUND_FAILURE_ATTRIBUTION,
  SETTLEMENT_AFTER_FINAL_STATE,
  SETTLEMENT_ON_CANCELLED_SEAT,
  SETTLEMENT_SOURCE_MISMATCH,
} from "./payment-operations";
import { setBookingPayment, setBookingPaymentIfNotFinal } from "./payments";

const ctx = fileScopedShopContext();
const OTHER_SHOP = "99999999-8888-4777-8666-555555555555";

async function heldSeat() {
  const { db, shop } = ctx;
  const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
  const reef = trips.find((trip) => trip.title.startsWith("Two-Tank Reef — Molasses"));
  if (!reef) throw new Error("demo reef trip missing");
  const [entry] = await getTripRoster(db, shop.id, reef.id);
  if (!entry) throw new Error("demo booking missing");
  const bookingId = entry.booking.id;
  await setBookingPayment(db, { shopId: shop.id, bookingId, status: "unpaid", currency: "usd" });
  await cancelBooking(db, shop.id, bookingId);
  const settle = () =>
    db.transaction((tx) =>
      setBookingPaymentIfNotFinal(tx, {
        shopId: shop.id,
        bookingId,
        status: "paid",
        currency: "usd",
        amountCents: 2_000,
        provider: "stripe",
        providerRef: "cs_held",
        operation: "checkout_settled",
      }),
    );
  await settle();
  const [hold] = await db
    .select()
    .from(paymentOperationIntents)
    .where(eq(paymentOperationIntents.stripeObjectId, "cs_held"));
  if (!hold) throw new Error("no hold");
  const actorPersonId = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
  const mark = (input: { shopId?: string; holdId?: string } = {}) =>
    markReconciliationHoldHandled(db, {
      shopId: shop.id,
      holdId: hold.id,
      actorPersonId,
      ...input,
    });
  const waiting = async () =>
    (await listUnfinished(db, shop.id, "payment_operation")).map((row) => row.intent.id);
  const read = async () => {
    const [row] = await db
      .select()
      .from(paymentOperationIntents)
      .where(eq(paymentOperationIntents.id, hold.id));
    return row;
  };
  return { db, shop, bookingId, hold, actorPersonId, mark, waiting, read, settle };
}

describe("marking held money handled", () => {
  it.each([SETTLEMENT_ON_CANCELLED_SEAT, SETTLEMENT_AFTER_FINAL_STATE, SETTLEMENT_SOURCE_MISMATCH])(
    "closes a %s hold, naming who and when, and keeps the amount",
    async (code) => {
      const f = await heldSeat();
      await f.db
        .update(paymentOperationIntents)
        .set({ errorMessage: code })
        .where(eq(paymentOperationIntents.id, f.hold.id));
      expect(await f.waiting()).toContain(f.hold.id);

      expect(await f.mark()).toBe("handled");

      expect(await f.waiting()).not.toContain(f.hold.id);
      expect(await f.read()).toMatchObject({
        status: "succeeded",
        amountCents: 2_000,
        errorMessage: code,
        markedHandledByPersonId: f.actorPersonId,
        resolvedAt: expect.any(Date),
      });
      expect(
        await f.db
          .select({ bookingId: activityEvents.bookingId, actor: activityEvents.actorPersonId })
          .from(activityEvents)
          .where(eq(activityEvents.code, "payment_hold_handled")),
      ).toEqual([{ bookingId: f.bookingId, actor: f.actorPersonId }]);
    },
  );

  it("does not come back when Stripe redelivers the payment", async () => {
    const f = await heldSeat();
    await f.mark();
    await f.settle();
    expect(await f.waiting()).not.toContain(f.hold.id);
    expect(
      await f.db
        .select({ id: paymentOperationIntents.id })
        .from(paymentOperationIntents)
        .where(eq(paymentOperationIntents.stripeObjectId, "cs_held")),
    ).toHaveLength(1);
  });

  it("refuses another shop's hold and a second tap", async () => {
    const f = await heldSeat();
    expect(await f.mark({ shopId: OTHER_SHOP })).toBe("not_found");
    expect(await f.waiting()).toContain(f.hold.id);
    expect(await f.mark()).toBe("handled");
    expect(await f.mark()).toBe("not_found");
  });

  it.each([null, "unanswered", REFUND_FAILURE_ATTRIBUTION, "unattributed_refund:2000"])(
    "refuses an operation that is not a hold (%s), which may still be money in flight",
    async (errorMessage) => {
      const f = await heldSeat();
      await f.db
        .update(paymentOperationIntents)
        .set({ errorMessage })
        .where(eq(paymentOperationIntents.id, f.hold.id));
      expect(await f.mark()).toBe("not_found");
      expect((await f.read())?.status).toBe("started");
    },
  );
});
