import { inArray } from "drizzle-orm";
import type { DbExecutor } from "@/db/client";
import { type PaymentEntrySeed, paymentEntries } from "@/db/money/payments";
import { bookingPaymentEvents, orderLineItems, orders } from "@/db/schema";
import type { HistorySeat, HistorySeatPlan } from "./history-seats";

/** Monroe County sales tax (6% + 1.5%) on seeded history, so "Tax collected" is real; `shops.tax_enabled` stays off (`e2e/tax.spec.ts`). */
const DEMO_SALES_TAX_RATE = 0.075;

/** What was collected on top of a net figure, to the cent. */
export function salesTaxCents(netCents: number): number {
  return Math.round(netCents * DEMO_SALES_TAX_RATE);
}

const depositCents = (price: number) => Math.round((price * 0.3) / 100) * 100;

type HistoryInvoice = {
  stripeInvoiceId: string;
  netCents: number;
  taxCents: number;
  kind: "deposit" | "trip_fee";
};

/** The back-fill's invoices, decided up front so payment `providerRef` and tax agree; keyed by plan index. */
export function planHistoryInvoices(
  shopId: string,
  plans: readonly HistorySeatPlan[],
  bookingRows: readonly HistorySeat[],
): Map<number, HistoryInvoice> {
  const invoices = new Map<number, HistoryInvoice>();
  let invoiceSeq = 0;
  plans.forEach((plan, i) => {
    if (!bookingRows[i] || !plan.order) return;
    const isDeposit = plan.payment === "deposit_paid";
    const netCents = isDeposit ? depositCents(plan.price) : plan.price;
    invoiceSeq++;
    invoices.set(i, {
      // Fabricated, the same convention the tips below use — the demo never
      // connects an account, which is why the order page disables
      // Refresh/Void/Refund on a demo shop (orders/[id]/page).
      stripeInvoiceId: `in_demo_${shopId}_${invoiceSeq}`,
      netCents,
      taxCents: salesTaxCents(netCents),
      kind: isDeposit ? "deposit" : "trip_fee",
    });
  });
  return invoices;
}

// Payments: what actually came in. Unpaid leaves no row (an absent row reads
// as unpaid, exactly as in production); a refund records the reversal.
export function historyPayments(
  shopId: string,
  plans: readonly HistorySeatPlan[],
  bookingRows: readonly HistorySeat[],
  invoices: ReadonlyMap<number, HistoryInvoice>,
) {
  return plans
    .map((plan, i) => {
      const booking = bookingRows[i];
      if (!booking || plan.payment === "unpaid") return null;
      const net =
        plan.payment === "refunded"
          ? 0
          : plan.payment === "deposit_paid"
            ? depositCents(plan.price)
            : plan.price;
      // A refund leaves nothing held, so there is no tax on it either.
      const invoice = net > 0 ? invoices.get(i) : undefined;
      return {
        shopId,
        bookingId: booking.id,
        status: plan.payment,
        // The collected total, tax on top (`tax_behavior: "exclusive"`, src/lib/money/payments/invoicing.ts).
        amountCents: net + (invoice?.taxCents ?? 0),
        currency: "usd" as const,
        provider: "stripe",
        // `providerRef` links payment to invoice, which `monthlyReport` needs to report tax.
        providerRef: invoice?.stripeInvoiceId ?? null,
        updatedAt: plan.createdAt,
        createdAt: plan.createdAt,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== null);
}

export async function insertSeatPayments(db: DbExecutor, payments: readonly PaymentEntrySeed[]) {
  if (payments.length === 0) return;
  const invoiceIds = payments.flatMap(({ providerRef }) => providerRef ?? []);
  const paidOrders = await db
    .select({ id: orders.id, stripeInvoiceId: orders.stripeInvoiceId })
    .from(orders)
    .where(inArray(orders.stripeInvoiceId, invoiceIds));
  const orderIdByInvoice = new Map(paidOrders.map((order) => [order.stripeInvoiceId, order.id]));
  const entries = payments.map((payment): PaymentEntrySeed => {
    const orderId = orderIdByInvoice.get(payment.providerRef ?? "");
    return orderId
      ? { ...payment, receiptSource: { orderId }, operation: "order_settled" }
      : payment;
  });
  await db.insert(bookingPaymentEvents).values(paymentEntries(entries));
}

// Paid invoices, so a diver's profile shows a real billing history — and, via
// the `providerRef` written on their payment rows above, so the monthly
// report has some tax to report.
export async function insertHistoryOrders(
  db: DbExecutor,
  ctx: {
    shopId: string;
    createdByPersonId: string;
    plans: readonly HistorySeatPlan[];
    bookingRows: readonly HistorySeat[];
    invoices: ReadonlyMap<number, HistoryInvoice>;
  },
): Promise<void> {
  const { shopId, createdByPersonId, plans, bookingRows, invoices } = ctx;
  const orderRows: Array<{
    booking: { id: string; personId: string };
    invoice: { stripeInvoiceId: string; netCents: number; taxCents: number };
    kind: "deposit" | "trip_fee";
    title: string;
    date: Date;
  }> = [];
  plans.forEach((plan, i) => {
    const booking = bookingRows[i];
    const invoice = invoices.get(i);
    if (!booking || !invoice) return;
    orderRows.push({
      booking: { id: booking.id, personId: plan.personId },
      invoice,
      kind: invoice.kind,
      title: invoice.kind === "deposit" ? "Trip deposit" : "Two-tank charter",
      date: plan.createdAt,
    });
  });
  if (orderRows.length > 0) {
    const insertedOrders = await db
      .insert(orders)
      .values(
        orderRows.map((row, index) => ({
          shopId,
          bookingId: row.booking.id,
          personId: row.booking.personId,
          createdByPersonId,
          status: "paid" as const,
          currency: "usd" as const,
          // Tax on top of the listed price (`tax_behavior: "exclusive"`), as `monthlyReport` assumes.
          totalCents: row.invoice.netCents + row.invoice.taxCents,
          amountPaidCents: row.invoice.netCents + row.invoice.taxCents,
          taxCents: row.invoice.taxCents,
          description: row.title,
          stripeAccountId: "acct_demo",
          stripeCustomerId: `cus_demo_${shopId}_${index + 1}`,
          stripeInvoiceId: row.invoice.stripeInvoiceId,
          finalizedAt: row.date,
          paidAt: row.date,
          createdAt: row.date,
          updatedAt: row.date,
        })),
      )
      .returning();
    await db.insert(orderLineItems).values(
      insertedOrders.map((order, i) => {
        const source = orderRows[i];
        return {
          shopId,
          orderId: order.id,
          kind: source?.kind ?? ("trip_fee" as const),
          description: source?.title ?? "Charter",
          quantity: 1,
          // The line is what was sold, before tax.
          unitAmountCents: source?.invoice.netCents ?? order.totalCents,
        };
      }),
    );
  }
}
