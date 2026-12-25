import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import {
  bookings,
  orderLineItems,
  orders,
  tripRequirements,
  tripsWithDeleted,
  waiverTemplates,
} from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { insertBooking, insertPerson, insertShop, insertTrip } from "@/test/rows";
import { setBookingPayment } from "@/test/seat-payment";
import { charterContext, markSeat, seatBlockerCodes } from "@/test/training-mark-context";
import { getBookingReadiness, getBookingReadinessDetail, listTripReadiness } from "./load";

const ctx = fileScopedShopContext();
const NOBODY = "00000000-0000-4000-8000-000000000001";

async function seatAt(shopId: string) {
  const trip = await insertTrip(ctx.db, shopId);
  const person = await insertPerson(ctx.db, shopId);
  return insertBooking(ctx.db, { shopId, tripId: trip.id, personId: person.id });
}

describe("one seat's readiness", () => {
  it("is nothing for a seat this shop does not have, and for one that was cancelled", async () => {
    const { db, shop } = ctx;
    const seat = await seatAt(shop.id);
    expect(await getBookingReadiness(db, shop.id, seat.id)).not.toBeNull();
    expect(await getBookingReadiness(db, shop.id, NOBODY)).toBeNull();
    expect(await getBookingReadiness(db, NOBODY, seat.id)).toBeNull();
    await db.update(bookings).set({ status: "cancelled" }).where(eq(bookings.id, seat.id));
    expect(await getBookingReadiness(db, shop.id, seat.id)).toBeNull();
  });

  it("still asks for a release at a shop that has written none yet", async () => {
    const { db } = ctx;
    const shop = await insertShop(db, { name: "No Release Yet" });
    const seat = await seatAt(shop.id);
    expect(await db.$count(waiverTemplates, eq(waiverTemplates.shopId, shop.id))).toBe(0);
    const [row] = await listTripReadiness(db, shop.id, seat.tripId);
    expect(row?.readiness.status).toBe("blocked");
  });
});

it("lets no training mark stand on a departure that was deleted", async () => {
  const charter = await charterContext(ctx);
  expect(await markSeat(charter)).toMatchObject({ ok: true });
  expect(await seatBlockerCodes(charter)).not.toContain("training_mark_invalid");
  await ctx.db
    .update(tripsWithDeleted)
    .set({ deletedAt: nowDate() })
    .where(eq(tripsWithDeleted.id, charter.charter.id));
  expect(await seatBlockerCodes(charter)).toContain("training_mark_invalid");
});

describe("a deposit", () => {
  /** A paid Stripe invoice for one line, landed on the seat as its deposit. */
  async function depositedFor(kind: "rental" | "trip_fee") {
    const { db, shop } = ctx;
    const seat = await seatAt(shop.id);
    await db
      .insert(tripRequirements)
      .values({ shopId: shop.id, tripId: seat.tripId, requiresPayment: true })
      .onConflictDoUpdate({ target: tripRequirements.tripId, set: { requiresPayment: true } });
    const stripeInvoiceId = `in_${seat.id}`;
    const [order] = await db
      .insert(orders)
      .values({
        shopId: shop.id,
        personId: seat.personId,
        bookingId: seat.id,
        createdByPersonId: seat.personId,
        status: "paid",
        currency: "usd",
        totalCents: 4_000,
        amountPaidCents: 4_000,
        stripeAccountId: "acct_test",
        stripeCustomerId: "cus_test",
        stripeInvoiceId,
        paidAt: nowDate(),
      })
      .returning();
    if (!order) throw new Error("order missing");
    await db.insert(orderLineItems).values({
      shopId: shop.id,
      orderId: order.id,
      kind,
      description: kind,
      quantity: 1,
      unitAmountCents: 4_000,
    });
    await setBookingPayment(db, {
      shopId: shop.id,
      bookingId: seat.id,
      status: "deposit_paid",
      amountCents: 4_000,
      currency: "usd",
      provider: "stripe",
      providerRef: stripeInvoiceId,
      operation: "order_settled",
    });
    return seat;
  }

  it.each([
    ["trip_fee", false],
    ["rental", true],
  ] as const)("made of a %s alone leaves the seat still owing: %s", async (kind, owes) => {
    const { db, shop } = ctx;
    const seat = await depositedFor(kind);
    const [row] = await listTripReadiness(db, shop.id, seat.tripId);
    const detail = await getBookingReadinessDetail(db, seat.id);
    for (const read of [row, detail]) {
      expect(read?.paidOnlyExtras).toBe(owes);
      expect(read?.readiness.blockers.some(({ code }) => code === "payment_due")).toBe(owes);
    }
  });
});
