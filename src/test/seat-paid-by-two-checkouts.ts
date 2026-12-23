import { and, eq, sum } from "drizzle-orm";
import { createBooking } from "@/db/bookings/bookings";
import type { AppDb, DbExecutor } from "@/db/client";
import { markCheckoutPaidBySessionId } from "@/db/money/checkouts";
import {
  applyInvoicePaid,
  createOrder,
  recordOrderPaymentIntent,
  recordPaymentOnOpenOrder,
} from "@/db/money/orders";
import { getBookingPayment } from "@/db/money/payments";
import { recordStripeChargeRefund } from "@/db/money/refunds";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "@/db/money/stripe-accounts";
import {
  bookings,
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  collectionEntries,
  orders,
} from "@/db/schema";
import { createTrip } from "@/db/trips/trips";
import { recordStripeRefundFailure } from "@/features/money/refund-failures";
import type { ShopCurrency } from "@/lib/money/money";
import type { InvoicingProvider } from "@/lib/money/payments/invoicing";
import { nowDate } from "@/lib/time/clock";
import { advanceClock } from "@/test/clock";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";

export const DEPOSIT_CENTS = 3_000;
export const BALANCE_CENTS = 7_000;
const ACCOUNT = "acct_two_checkouts";

export type CheckoutName = "deposit" | "balance";
export type BalanceSource = "checkout" | "invoice" | "counter";

export type SeatPaidTwice = {
  shopId: string;
  bookingId: string;
  checkoutIds: Record<CheckoutName, string>;
  sessionIds: Record<CheckoutName, string>;
  pay: (name: CheckoutName, on?: AppDb) => Promise<void>;
  refunded: (name: CheckoutName, cumulativeCents: number, on?: AppDb) => Promise<void>;
  failed: (name: CheckoutName, refundId: string, amountCents: number, on?: AppDb) => Promise<void>;
  seat: (on?: AppDb) => ReturnType<typeof getBookingPayment>;
  refundedOn: (name: CheckoutName, on?: AppDb) => Promise<number>;
  ledgerOf: (name: CheckoutName, on?: AppDb) => Promise<number>;
};

const BALANCE_INVOICE = "in_two_balance";

const balanceInvoicing: InvoicingProvider = {
  async createInvoice(request) {
    return {
      status: "created",
      stripeCustomerId: "cus_two_balance",
      stripeInvoiceId: BALANCE_INVOICE,
      stripeStatus: "open",
      hostedInvoiceUrl: null,
      invoicePdfUrl: null,
      totalCents: request.lineItems.reduce((s, i) => s + i.quantity * i.unitAmountCents, 0),
      taxCents: 0,
    };
  },
  async markInvoicePaidOutOfBand() {
    return { status: "paid" as const };
  },
  async voidInvoice() {
    return { status: "voided" };
  },
  async refundInvoice() {
    return { status: "failed" };
  },
  async retrieveInvoice() {
    return { status: "failed" };
  },
  async resendInvoice() {
    return { status: "sent" };
  },
};

export async function openSeatCheckout(
  db: DbExecutor,
  input: {
    shopId: string;
    tripId: string;
    bookingIds: readonly string[];
    cents: number;
    isDeposit: boolean;
    accountId: string;
    sessionId: string;
    paymentIntentId: string;
    currency?: ShopCurrency;
    settledAt?: Date;
  },
) {
  const totalCents = input.cents * input.bookingIds.length;
  const settled = input.settledAt && {
    status: "completed" as const,
    completedAt: input.settledAt,
    settledTotalCents: totalCents,
  };
  const [checkout] = await db
    .insert(checkoutsOfEitherPurpose)
    .values({
      ...settled,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      shopId: input.shopId,
      tripId: input.tripId,
      currency: input.currency ?? "usd",
      amountPerDiverCents: input.cents,
      totalCents,
      taxCents: 0,
      isDeposit: input.isDeposit,
      stripeAccountId: input.accountId,
      stripeSessionId: input.sessionId,
      stripePaymentIntentId: input.paymentIntentId,
    })
    .returning();
  if (!checkout) throw new Error("checkout not opened");
  await db.insert(checkoutBookingsOfEitherPurpose).values(
    input.bookingIds.map((bookingId) => ({
      shopId: input.shopId,
      checkoutId: checkout.id,
      bookingId,
      tripCents: input.cents,
    })),
  );
  return checkout;
}

const intentOf = (name: CheckoutName) => `pi_two_${name}`;

export async function seatPaidByTwoCheckouts(
  db: AppDb,
  shopId: string,
  balanceBy: BalanceSource = "checkout",
): Promise<SeatPaidTwice> {
  await upsertShopStripeAccount(db, shopId, ACCOUNT);
  await setShopStripeAccountStatus(db, ACCOUNT, {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
  const trip = await createTrip(db, {
    shopId,
    title: "Deposit then balance",
    startsAt: new Date("2031-08-02T12:00:00Z"),
    endsAt: new Date("2031-08-02T16:00:00Z"),
    capacity: 4,
  });
  if (!trip) throw new Error("departure not created");
  const seated = await createBooking(db, {
    actor: "staff",
    shopId,
    tripId: trip.id,
    fullName: "Deposit Then Balance Diver",
    email: "deposit.balance@example.com",
  });
  if (!seated.ok) throw new Error("seat not booked");
  const open = (name: CheckoutName, cents: number) =>
    openSeatCheckout(db, {
      shopId,
      tripId: trip.id,
      bookingIds: [seated.bookingId],
      cents,
      isDeposit: name === "deposit",
      accountId: ACCOUNT,
      sessionId: `cs_two_${name}`,
      paymentIntentId: intentOf(name),
    });
  const deposit = await open("deposit", DEPOSIT_CENTS);
  const balance =
    balanceBy === "checkout"
      ? await open("balance", BALANCE_CENTS)
      : await invoiceTheBalance(db, shopId, seated.bookingId);
  const checkouts = { deposit, balance };
  const byInvoice = (name: CheckoutName) => balanceBy !== "checkout" && name === "balance";
  return {
    shopId,
    bookingId: seated.bookingId,
    checkoutIds: { deposit: deposit.id, balance: balance.id },
    sessionIds: { deposit: deposit.stripeSessionId, balance: balance.stripeSessionId },
    pay: async (name, on = db) => {
      advanceClock();
      if (byInvoice(name) && balanceBy === "counter") {
        const paid = await recordPaymentOnOpenOrder(
          on,
          {
            shopId,
            orderId: balance.id,
            actorPersonId: await seededStaffPersonId(on, shopId, SEEDED_OWNER_EMAIL),
            collection: "cash",
          },
          balanceInvoicing,
        );
        if (!paid.ok) throw new Error(`balance not taken at the desk: ${paid.reason}`);
        return;
      }
      if (byInvoice(name)) {
        await applyInvoicePaid(on, {
          stripeInvoiceId: BALANCE_INVOICE,
          amountPaidCents: BALANCE_CENTS,
          expectedAccountId: ACCOUNT,
        });
        await recordOrderPaymentIntent(on, {
          stripeInvoiceId: BALANCE_INVOICE,
          paymentIntentId: intentOf(name),
        });
        return;
      }
      await markCheckoutPaidBySessionId(on, {
        stripeSessionId: checkouts[name].stripeSessionId,
        expectedAccountId: ACCOUNT,
        settledTotalCents: checkouts[name].totalCents,
        settledTaxCents: 0,
      });
    },
    refunded: async (name, cumulativeCents, on = db) => {
      advanceClock();
      await recordStripeChargeRefund(on, {
        stripeAccountId: ACCOUNT,
        paymentIntentId: intentOf(name),
        chargeId: `ch_two_${name}`,
        amountRefundedCents: cumulativeCents,
        occurredAt: nowDate(),
      });
    },
    failed: async (name, refundId, amountCents, on = db) => {
      advanceClock();
      await recordStripeRefundFailure(on, {
        stripeAccountId: ACCOUNT,
        paymentIntentId: intentOf(name),
        refund: {
          id: refundId,
          amountCents,
          currency: "usd",
          status: "failed",
          failureReason: "expired_or_canceled_card",
        },
        occurredAt: nowDate(),
      });
    },
    seat: (on = db) => getBookingPayment(on, shopId, seated.bookingId),
    refundedOn: async (name, on = db) => {
      const table = byInvoice(name) ? orders : checkoutsOfEitherPurpose;
      const [row] = await on
        .select({ cents: table.refundedCents })
        .from(table)
        .where(eq(table.id, checkouts[name].id));
      return row?.cents ?? 0;
    },
    ledgerOf: async (name, on = db) => {
      const [row] = await on
        .select({ cents: sum(collectionEntries.amountCents) })
        .from(collectionEntries)
        .where(
          and(
            eq(collectionEntries.sourceType, byInvoice(name) ? "order" : "checkout"),
            eq(collectionEntries.sourceId, checkouts[name].id),
          ),
        );
      return Number(row?.cents ?? 0);
    },
  };
}

async function invoiceTheBalance(db: AppDb, shopId: string, bookingId: string) {
  const [seat] = await db
    .select({ personId: bookings.personId })
    .from(bookings)
    .where(and(eq(bookings.shopId, shopId), eq(bookings.id, bookingId)));
  if (!seat) throw new Error("seat missing");
  const created = await createOrder(
    db,
    {
      shopId,
      personId: seat.personId,
      createdByPersonId: await seededStaffPersonId(db, shopId, SEEDED_OWNER_EMAIL),
      bookingId,
      lineItems: [
        { kind: "trip_fee", description: "Balance", quantity: 1, unitAmountCents: BALANCE_CENTS },
      ],
    },
    balanceInvoicing,
  );
  if (!created.ok) throw new Error(`balance not invoiced: ${created.reason}`);
  return {
    id: created.order.id,
    stripeSessionId: BALANCE_INVOICE,
    totalCents: BALANCE_CENTS,
  };
}
