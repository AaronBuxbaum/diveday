import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { bookingPayments, bookings, divePackageEntitlements, orders } from "@/db/schema";
import type { CheckoutProvider } from "@/lib/money/payments/checkout";
import { HOUR_MS, nowDate, nowMs } from "@/lib/time/clock";
import { fakeCheckout } from "@/test/fakes";
import { raceShop } from "@/test/postgres-shop";
import { insertBooking, insertPerson, insertStaff, insertTrip } from "@/test/rows";
import { openSeatCheckout } from "@/test/seat-checkout";
import { setBookingPayment } from "@/test/seat-payment";
import { createDivePackage, grantPackageEntitlements } from "./dive-packages";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

export const FARE = 10_000;

export function stripe(outcome: "refunds" | "refuses" = "refunds") {
  const asked: string[] = [];
  const refundId = `re_${randomBytes(4).toString("hex")}`;
  const provider: CheckoutProvider = fakeCheckout({
    async createCheckoutSession(request) {
      const made = await fakeCheckout().createCheckoutSession(request);
      if (made.status !== "created") return made;
      return { ...made, stripeSessionId: `cs_${randomBytes(6).toString("hex")}` };
    },
    async refundCheckoutSession(_account, sessionId) {
      asked.push(sessionId);
      return outcome === "refunds" ? { status: "refunded", refundId } : { status: "failed" };
    },
  });
  return { provider, asked, refundId };
}

export async function moneyShop(db: AppDb) {
  const shop = await raceShop(db, "Money Race");
  const account = `acct_${randomBytes(5).toString("hex")}`;
  await upsertShopStripeAccount(db, shop.id, account);
  await setShopStripeAccountStatus(db, account, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const staff = await insertStaff(db, shop.id, ["owner"]);
  const trip = async (title: string, over: { plannedDives?: number } = {}) => {
    const startsAt = new Date(nowMs() + 30 * 24 * HOUR_MS);
    return insertTrip(db, shop.id, {
      title,
      startsAt,
      endsAt: new Date(startsAt.getTime() + 4 * HOUR_MS),
      capacity: 8,
      priceCents: FARE,
      cancellationWindowHours: 48,
      ...over,
    });
  };
  const diver = (name: string) =>
    insertPerson(db, shop.id, { fullName: name, email: `${name}@example.com` });
  return { shopId: shop.id, account, staffId: staff.id, trip, diver };
}

export async function seat(db: AppDb, over: { status?: "booked" | "cancelled" } = {}) {
  const shop = await moneyShop(db);
  const trip = await shop.trip("Reef");
  const person = await shop.diver("ana");
  const booking = await insertBooking(
    db,
    { shopId: shop.shopId, tripId: trip.id, personId: person.id },
    { status: over.status ?? "booked" },
  );
  return { ...shop, tripId: trip.id, personId: person.id, bookingId: booking.id };
}

export async function paidSeat(db: AppDb, over: { status?: "booked" | "cancelled" } = {}) {
  const world = await seat(db);
  const sessionId = `cs_${randomBytes(6).toString("hex")}`;
  const paymentIntentId = `pi_${randomBytes(6).toString("hex")}`;
  const checkout = await openSeatCheckout(db, {
    shopId: world.shopId,
    tripId: world.tripId,
    bookingIds: [world.bookingId],
    cents: FARE,
    isDeposit: false,
    accountId: world.account,
    sessionId,
    paymentIntentId,
    settledAt: nowDate(),
  });
  await setBookingPayment(db, {
    shopId: world.shopId,
    bookingId: world.bookingId,
    status: "paid",
    amountCents: FARE,
    currency: "usd",
    provider: "stripe",
    providerRef: sessionId,
    operation: "checkout_settled",
  });
  if (over.status)
    await db.update(bookings).set({ status: over.status }).where(eq(bookings.id, world.bookingId));
  return { ...world, checkoutId: checkout.id, sessionId, paymentIntentId };
}

export const failureOf = (w: { account: string; paymentIntentId: string }, refundId: string) => ({
  stripeAccountId: w.account,
  paymentIntentId: w.paymentIntentId,
  refund: {
    id: refundId,
    amountCents: FARE,
    currency: "usd",
    status: "failed",
    failureReason: "expired_or_canceled_card",
  },
  occurredAt: nowDate(),
});

export async function paymentOf(db: AppDb, bookingId: string) {
  const [payment] = await db
    .select()
    .from(bookingPayments)
    .where(eq(bookingPayments.bookingId, bookingId));
  return payment;
}

export async function givePackage(
  db: AppDb,
  shop: { shopId: string; staffId: string; account: string },
  personId: string,
  diveCount: number,
) {
  const pkg = await createDivePackage(db, {
    shopId: shop.shopId,
    name: "Prepaid dives",
    diveCount,
    priceCents: 30_000,
    scope: "all",
    validUntil: null,
  });
  const [order] = await db
    .insert(orders)
    .values({
      shopId: shop.shopId,
      personId,
      createdByPersonId: shop.staffId,
      status: "paid",
      paidAt: nowDate(),
      totalCents: 30_000,
      amountPaidCents: 30_000,
      currency: "usd",
      stripeAccountId: shop.account,
      stripeCustomerId: `cus_${randomBytes(4).toString("hex")}`,
      stripeInvoiceId: `in_${randomBytes(4).toString("hex")}`,
    })
    .returning();
  if (!pkg || !order) throw new Error("package not sold");
  await grantPackageEntitlements(db, {
    shopId: shop.shopId,
    packageId: pkg.id,
    personId,
    orderId: order.id,
    diveCount,
    validUntil: null,
  });
}

export async function divesSpent(db: AppDb, shopId: string, bookingIds: readonly string[]) {
  const rows = await db
    .select({ bookingId: divePackageEntitlements.bookingId })
    .from(divePackageEntitlements)
    .where(eq(divePackageEntitlements.shopId, shopId));
  return bookingIds.map((id) => rows.filter((row) => row.bookingId === id).length);
}

export async function owedSeat(db: AppDb) {
  const world = await paidSeat(db, { status: "cancelled" });
  await db
    .update(bookings)
    .set({
      cancellationRefundOwedAt: nowDate(),
      cancellationRefundOwedReason: "card_not_sent",
      cancellationRefundOwedBy: "shop",
    })
    .where(eq(bookings.id, world.bookingId));
  return world;
}
