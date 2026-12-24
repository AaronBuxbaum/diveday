import "@/test/harness";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { cancelBooking } from "@/db/bookings/bookings";
import { countDivesSpentOnBooking } from "@/db/money/dive-packages";
import { applyInvoicePaid, createOrder, recordOrderPaymentIntent } from "@/db/money/orders";
import { fakeInvoicing, invoiceIdOf } from "@/db/money/orders.test-support";
import { getBookingPayment, listBookingPaymentEvents } from "@/db/money/payments";
import { queueBookingRefundOnShopCancellation, recordStripeChargeRefund } from "@/db/money/refunds";
import { bookings, divePackageEntitlements } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { fileScopedShopContext } from "@/test/db";
import { DEPOSIT_CENTS, openMoneyWorld } from "@/test/seat-money-world";
import { setBookingPayment } from "@/test/seat-payment";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { setTripStatus } from "./trips";
import { reinstateTrip } from "./trips-minimum";

const ctx = fileScopedShopContext();
const DIVES_ON_THE_DAY = 2;
const GEAR = 2_500;

let gearAccount: string | null = null;
let world: Awaited<ReturnType<typeof openMoneyWorld>>;

const divesSpent = () => countDivesSpentOnBooking(ctx.db, world.shopId, world.seatIds.ana);
const anasPayment = () => getBookingPayment(ctx.db, world.shopId, world.seatIds.ana);

async function callOffByCrew() {
  advanceClock();
  await setTripStatus(ctx.db, {
    shopId: world.shopId,
    tripId: world.tripId,
    status: "cancelled",
  });
  return queueBookingRefundOnShopCancellation(ctx.db, {
    shopId: world.shopId,
    bookingId: world.seatIds.ana,
  });
}

async function payGear() {
  const [seat] = await ctx.db.select().from(bookings).where(eq(bookings.id, world.seatIds.ana));
  if (!seat) throw new Error("seat missing");
  const made = await createOrder(
    ctx.db,
    {
      shopId: world.shopId,
      personId: seat.personId,
      createdByPersonId: await seededStaffPersonId(ctx.db, world.shopId, SEEDED_OWNER_EMAIL),
      bookingId: seat.id,
      lineItems: [{ kind: "rental", description: "Gear", quantity: 1, unitAmountCents: GEAR }],
    },
    fakeInvoicing(),
  );
  if (!made.ok) throw new Error(made.reason);
  const stripeInvoiceId = invoiceIdOf(made.order);
  advanceClock();
  await applyInvoicePaid(ctx.db, { stripeInvoiceId, amountPaidCents: GEAR });
  await recordOrderPaymentIntent(ctx.db, { stripeInvoiceId, paymentIntentId: "pi_gear" });
  gearAccount = made.order.stripeAccountId;
}

async function refundGear() {
  advanceClock();
  await recordStripeChargeRefund(ctx.db, {
    stripeAccountId: gearAccount ?? "",
    paymentIntentId: "pi_gear",
    chargeId: "ch_gear",
    amountRefundedCents: GEAR,
    occurredAt: nowDate(),
  });
}

async function reinstate() {
  advanceClock();
  expect(await reinstateTrip(ctx.db, world.shopId, world.tripId)).toMatchObject({ ok: true });
}

describe("a package seat on a departure called off and reinstated", () => {
  beforeEach(async () => {
    world = await openMoneyWorld(ctx, { seats: ["ana", "ben"], package: "covers the seat" });
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
  });

  it("gives the dives back at once, even when staff may not refund", async () => {
    expect(await callOffByCrew()).toEqual({ status: "dive_returned" });
    expect(await divesSpent()).toBe(0);
    expect(await anasPayment()).toMatchObject({ status: "unpaid" });
    expect(await callOffByCrew()).toEqual({ status: "dive_returned" });
  });

  it("takes them again once when the departure is back, for a seat still held", async () => {
    await callOffByCrew();
    await reinstate();
    await reinstate();
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
    expect(await anasPayment()).toMatchObject({ status: "paid", provider: "dive_package" });
    const trail = await listBookingPaymentEvents(ctx.db, world.shopId, world.seatIds.ana);
    expect(trail[0]?.operation).toBe("package_consumed");
    expect(trail[1]?.operation).toBe("package_released");
    expect(await getBookingPayment(ctx.db, world.shopId, world.seatIds.ben)).toBeNull();
  });

  it("takes nothing for a seat the diver gave up meanwhile", async () => {
    await callOffByCrew();
    await cancelBooking(ctx.db, world.shopId, world.seatIds.ana);
    await reinstate();
    expect(await divesSpent()).toBe(0);
    expect(await anasPayment()).toMatchObject({ status: "unpaid" });
  });

  it("leaves the seat unpaid when the dives are gone", async () => {
    await callOffByCrew();
    await ctx.db
      .update(divePackageEntitlements)
      .set({ expiresAt: new Date("2020-01-01T00:00:00Z") })
      .where(eq(divePackageEntitlements.shopId, world.shopId));
    await reinstate();
    expect(await divesSpent()).toBe(0);
    expect(await anasPayment()).toMatchObject({ status: "unpaid" });
  });

  it("takes nothing when a package was given up long before the call-off", async () => {
    await cancelBooking(ctx.db, world.shopId, world.seatIds.ana);
    advanceClock();
    await setBookingPayment(ctx.db, {
      shopId: world.shopId,
      bookingId: world.seatIds.ana,
      status: "refunded",
      currency: "usd",
    });
    await ctx.db
      .update(bookings)
      .set({ status: "booked" })
      .where(eq(bookings.id, world.seatIds.ana));
    await callOffByCrew();
    await reinstate();
    expect(await divesSpent()).toBe(0);
  });
});

describe("a refunded seat on a departure called off and reinstated", () => {
  async function gearBesidePackage() {
    world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
    await payGear();
    await world.cancel(ctx.db, "ana", () => "refused");
    await world.restore(ctx.db, "ana");
    expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
  }

  it.each(["before", "after"] as const)(
    "spends the dives again when the gear money went back %s the call-off",
    async (when) => {
      await gearBesidePackage();
      if (when === "before") await refundGear();
      await callOffByCrew();
      if (when === "after") await refundGear();
      expect(await divesSpent()).toBe(0);
      expect(await anasPayment()).toMatchObject({ status: "refunded" });
      await reinstate();
      expect(await divesSpent()).toBe(DIVES_ON_THE_DAY);
      expect(await anasPayment()).toMatchObject({ status: "paid", provider: "dive_package" });
    },
  );

  it("spends nothing for a seat no package had paid for", async () => {
    world = await openMoneyWorld(ctx, { seats: ["ana"], package: "bought after booking" });
    await world.payOnline(ctx.db, "deposit", DEPOSIT_CENTS);
    await callOffByCrew();
    await world.chargeRefunded(ctx.db, "deposit", DEPOSIT_CENTS);
    expect(await anasPayment()).toMatchObject({ status: "refunded" });
    await reinstate();
    expect(await divesSpent()).toBe(0);
    expect(await anasPayment()).toMatchObject({ status: "refunded" });
  });
});
