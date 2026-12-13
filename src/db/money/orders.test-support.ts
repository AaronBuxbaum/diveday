import type { AppDb } from "@/db/client";
import type { orders } from "@/db/schema";
import { getTripRoster } from "@/db/trips/trips";
import { upcomingTripsWithCounts } from "@/db/trips/trips-queries.test-support";
import type {
  CreateInvoiceRequest,
  CreateInvoiceResult,
  InvoiceLookupResult,
  InvoicingProvider,
  RefundInvoiceResult,
  ResendInvoiceResult,
  VoidInvoiceResult,
} from "@/lib/money/payments/invoicing";
import { type fileScopedShopContext, seededShopContext } from "@/test/db";
import { SEEDED_OWNER_EMAIL, seededStaffPersonId } from "@/test/staff-session";
import { applyInvoicePaid } from "./orders";
import { setShopStripeAccountStatus, upsertShopStripeAccount } from "./stripe-accounts";

type Order = typeof orders.$inferSelect;

/**
 * {@link applyInvoicePaid} for a caller that wants the order: the row as it
 * now stands, or null when no order here holds the invoice or the event must
 * wait.
 */
export async function markOrderPaidByInvoiceId(
  db: AppDb,
  stripeInvoiceId: string,
  amountPaidCents: number,
  expectedAccountId?: string,
  taxCents?: number | null,
): Promise<Order | null> {
  const outcome = await applyInvoicePaid(db, {
    stripeInvoiceId,
    amountPaidCents,
    expectedAccountId,
    taxCents,
  });
  return outcome.status === "settled" || outcome.status === "counter" ? outcome.order : null;
}

export function fakeInvoicing(overrides: Partial<InvoicingProvider> = {}): InvoicingProvider {
  let counter = 0;
  return {
    async createInvoice(request: CreateInvoiceRequest): Promise<CreateInvoiceResult> {
      counter += 1;
      const totalCents = request.lineItems.reduce(
        (sum, item) => sum + item.quantity * item.unitAmountCents,
        0,
      );
      return {
        status: "created",
        stripeCustomerId: `cus_${counter}`,
        stripeInvoiceId: `in_${counter}`,
        stripeStatus: "open",
        hostedInvoiceUrl: `https://invoice.stripe.com/i/${request.stripeAccountId}/in_${counter}`,
        invoicePdfUrl: null,
        totalCents,
        taxCents: 0,
      };
    },
    async markInvoicePaidOutOfBand() {
      return { status: "paid" as const };
    },
    async voidInvoice(): Promise<VoidInvoiceResult> {
      return { status: "voided" };
    },
    async refundInvoice(): Promise<RefundInvoiceResult> {
      return { status: "refunded", refundId: "re_1" };
    },
    async retrieveInvoice(): Promise<InvoiceLookupResult> {
      return {
        status: "ok",
        invoice: {
          status: "paid",
          hostedInvoiceUrl: null,
          invoicePdfUrl: null,
          amountPaidCents: 22_000,
          totalCents: 22_000,
          taxCents: 0,
        },
      };
    },
    async resendInvoice(): Promise<ResendInvoiceResult> {
      return { status: "sent" };
    },
    ...overrides,
  };
}

export function orderContextFor(fileCtx: ReturnType<typeof fileScopedShopContext>) {
  return async function orderContext({ fresh = false } = {}) {
    const { db, shop } = fresh ? await seededShopContext() : fileCtx;
    const trips = await upcomingTripsWithCounts(db, shop.id, new Date(0));
    const reef = trips.find((t) => t.title.startsWith("Two-Tank Reef — Molasses"));
    if (!reef) throw new Error("demo reef trip missing");
    const [entry] = await getTripRoster(db, shop.id, reef.id);
    if (!entry) throw new Error("demo booking missing");
    // Whoever raises the invoice has to pass `createOrder`'s own owner/manager
    // check (H-20260724-staff-role-reach), so the fixture's creator is the seeded owner — not the diver
    // being billed, which is what these tests used before the gate existed.
    const staff = await seededStaffPersonId(db, shop.id, SEEDED_OWNER_EMAIL);
    return { db, shop, reef, entry, staff };
  };
}

export const lineItems = [
  {
    kind: "trip_fee" as const,
    description: "Two-tank charter",
    quantity: 1,
    unitAmountCents: 18_000,
  },
  {
    kind: "rental" as const,
    description: "Full rental set",
    quantity: 1,
    unitAmountCents: 4_000,
  },
];

export const EMPTY_PRICING = { title: "", priceCents: null, eLearningPriceCents: null };

/** A shop with a connected, charges-enabled Stripe account. */
export async function connectedShop(
  db: Awaited<ReturnType<typeof seededShopContext>>["db"],
  shopId: string,
) {
  await upsertShopStripeAccount(db, shopId, "acct_123");
  await setShopStripeAccountStatus(db, "acct_123", {
    chargesEnabled: true,
    payoutsEnabled: true,
    detailsSubmitted: true,
  });
}

/** The Stripe invoice id of an order a test created through Stripe; never a counter order. */
export function invoiceIdOf(order: { stripeInvoiceId: string | null }): string {
  if (!order.stripeInvoiceId) throw new Error("expected a Stripe-invoiced order");
  return order.stripeInvoiceId;
}
