import { eq } from "drizzle-orm";
import type { AppDb } from "@/db/client";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import { orders, shops } from "@/db/schema";
import { fakeInvoicing } from "@/test/fake-invoicing";
import { insertBooking, insertPerson, insertTrip } from "@/test/rows";
import type { ShopA } from "../fixture";

export const ACCOUNT = "acct_swept_money";
export const PRICE = 12_300;

export async function connect(db: AppDb, a: ShopA) {
  await upsertShopStripeAccount(db, a.shopId, ACCOUNT);
  await setShopStripeAccountStatus(db, ACCOUNT, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
}

export async function insertOrder(
  db: AppDb,
  a: ShopA,
  over: Partial<typeof orders.$inferInsert> & { personId: string; stripeInvoiceId: string },
) {
  const [order] = await db
    .insert(orders)
    .values({
      shopId: a.shopId,
      createdByPersonId: a.staffId,
      description: "Swept invoice",
      currency: "usd",
      status: "open",
      totalCents: PRICE,
      amountPaidCents: 0,
      stripeAccountId: ACCOUNT,
      stripeCustomerId: "cus_swept_money",
      ...over,
    })
    .returning({ id: orders.id });
  if (!order) throw new Error("no order was written");
  return order.id;
}

export async function seatWithOpenOrder(db: AppDb, a: ShopA) {
  await connect(db, a);
  const diver = await insertPerson(db, a.shopId, {
    fullName: "Ledger Quillfeather",
    email: "quillfeather@example.com",
  });
  const trip = await insertTrip(db, a.shopId, { title: "Ledger reef", priceCents: PRICE });
  const seat = await insertBooking(db, {
    shopId: a.shopId,
    tripId: trip.id,
    personId: diver.id,
  });
  const orderId = await insertOrder(db, a, {
    personId: diver.id,
    bookingId: seat.id,
    stripeInvoiceId: "in_swept_open",
  });
  return { personId: diver.id, tripId: trip.id, bookingId: seat.id, orderId };
}

export async function showAsDemo(db: AppDb, a: ShopA) {
  await db.update(shops).set({ isDemo: true }).where(eq(shops.id, a.shopId));
}

export const voidingInvoices = () =>
  fakeInvoicing({
    voidInvoice: async () => ({ status: "voided" }),
    markInvoicePaidOutOfBand: async () => ({ status: "paid" }),
    createInvoice: async () => ({
      status: "created",
      stripeCustomerId: "cus_swept_new",
      stripeInvoiceId: "in_swept_new",
      stripeStatus: "open",
      hostedInvoiceUrl: "https://invoice.example/new",
      invoicePdfUrl: null,
      totalCents: PRICE,
      taxCents: 0,
    }),
    retrieveInvoice: async () => ({
      status: "ok",
      invoice: {
        status: "paid",
        amountPaidCents: PRICE,
        hostedInvoiceUrl: "https://invoice.example/open",
        invoicePdfUrl: null,
        totalCents: PRICE,
        taxCents: 0,
      },
    }),
  });
