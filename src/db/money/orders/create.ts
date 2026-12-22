import { and, eq } from "drizzle-orm";
import { canPerson } from "@/db/accounts/authz";
import type { AppDb, DbExecutor } from "@/db/client";
import { recordOrderCollection } from "@/db/money/collection-ledger";
import { grantPackageEntitlementsForPaidOrder } from "@/db/money/dive-packages";
import {
  idempotencyKeyFor,
  markPaymentOperationUnanswered,
  recordPaymentOperationStripeObject,
  resolvePaymentOperation,
  startPaymentOperation,
} from "@/db/money/payment-operations";
import { setBookingPaymentIfNotFinal } from "@/db/money/payments";
import {
  canAcceptPayments,
  demoShopBillingAddress,
  getShopCurrency,
  getShopStripeAccount,
  getShopTax,
} from "@/db/money/stripe-accounts";
import { invoicingProviderFromEnvironment } from "@/db/money/stripe-providers";
import type { Order, OrderLineItemKind, OrderStatus } from "@/db/schema";
import {
  bookings,
  includingDeleted,
  orderLineItemKind,
  orderLineItems,
  orders,
  people,
  tripsWithDeleted,
} from "@/db/schema";
import { enqueueOrderIntegrationEvent } from "@/db/shop-setup/integration-events";
import { notRehearsal } from "@/db/trips/trips-live";
import { majorToMinor, type ShopCurrency } from "@/lib/money/money";
import { MAX_LINE_ITEMS_PER_ORDER } from "@/lib/money/order-limits";
import {
  type InvoiceCustomerAddress,
  type InvoicingProvider,
  isUsableInvoiceCustomerAddress,
} from "@/lib/money/payments/invoicing";
import type { ChargeTax } from "@/lib/money/tax";
import { nowDate } from "@/lib/time/clock";

export type NewOrderLineItem = {
  kind: OrderLineItemKind;
  /**
   * The words that go on the invoice, composed by the caller from its own
   * message bundle (docs ADR 20260731-domain-layer-copy-leaks) — this layer
   * never writes a sentence.
   *
   * Persisted verbatim into `order_line_items.description` and sent to Stripe.
   * That is deliberate and permanent: once the invoice is finalized, Stripe's
   * hosted page and PDF carry this exact wording forever, so the stored string
   * is a **frozen record of what was billed**, not a label to re-translate
   * later. Re-rendering it in a different language after the fact would make
   * DiveDay's copy of the invoice disagree with the diver's.
   */
  description: string;
  quantity: number;
  /** An integer count of the shop currency's minor unit — never a major-unit float. */
  unitAmountCents: number;
  /** Required for a `dive_package` line so a paid webhook can grant it. */
  packageId?: string;
};

export type NewOrderInput = {
  shopId: string;
  personId: string;
  /**
   * The staff member raising this invoice — provenance on the order row *and*
   * the actor `createOrder` authorizes, so it is never a stand-in id.
   */
  createdByPersonId: string;
  bookingId?: string | null;
  description?: string | null;
  lineItems: NewOrderLineItem[];
  /** Billing location sent to Stripe when this shop has tax enabled. */
  customerAddress?: InvoiceCustomerAddress;
};

export type CreateOrderOutcome =
  | { ok: true; order: Order }
  | {
      ok: false;
      reason:
        | "not_authorized"
        | "not_connected"
        | "invalid"
        | "tax_location_required"
        | "stripe_failed";
    };

// Defense-in-depth bounds (CR-016) matching the action-layer zod schema in
// src/app/shop/[shopSlug]/orders/create-order-actions.ts, so a caller that bypasses that
// form (a direct createOrder call, a future admin tool) can't persist an
// out-of-bounds line item either.
const MAX_LINE_ITEM_QUANTITY = 100;
/** In *major* units, so the ceiling means the same thing in every currency. */
export const MAX_LINE_ITEM_UNIT_AMOUNT_MAJOR = 100_000;
const MAX_LINE_ITEM_DESCRIPTION_LENGTH = 200;

// Same bound the action's zod schema enforces; the two layers must agree
// (CR-016 pattern, like the per-line description bound below).
export const MAX_ORDER_DESCRIPTION_LENGTH = 200;
const orderLineItemKindValues = new Set<string>(orderLineItemKind.enumValues);

/**
 * The line-item ceiling in the shop currency's own minor units. Derived from a
 * major-unit constant rather than a literal `100_000 * 100`, so a zero-decimal
 * currency gets the same ¥100,000 ceiling a two-decimal one gets at $100,000
 * — not a hundred times looser (docs ADR 20260731-shop-currency).
 */
export function maxLineItemUnitAmountCents(currency: ShopCurrency): number {
  return majorToMinor(MAX_LINE_ITEM_UNIT_AMOUNT_MAJOR, currency);
}

export function lineItemIsValid(item: NewOrderLineItem, maxUnitAmountCents: number): boolean {
  return (
    orderLineItemKindValues.has(item.kind) &&
    Number.isInteger(item.quantity) &&
    item.quantity >= 1 &&
    item.quantity <= MAX_LINE_ITEM_QUANTITY &&
    Number.isInteger(item.unitAmountCents) &&
    item.unitAmountCents >= 0 &&
    item.unitAmountCents <= maxUnitAmountCents &&
    item.description.trim().length > 0 &&
    item.description.length <= MAX_LINE_ITEM_DESCRIPTION_LENGTH
  );
}

/**
 * The Stripe invoice an order is backed by, or `null` for an order paid at the
 * counter (`collection` is `cash` or `card_machine`), which has none (ADR
 * 20261009-counter-payments). Every Stripe operation on an order goes through
 * this, so a counter order is refused by construction rather than by a
 * reminder: the check constraint `orders_stripe_ids_match_collection` makes
 * the three ids present exactly when `collection` is `stripe_invoice`.
 */
export function stripeInvoiceOf(order: Order): {
  stripeAccountId: string;
  stripeCustomerId: string;
  stripeInvoiceId: string;
} | null {
  if (order.collection !== "stripe_invoice") return null;
  const { stripeAccountId, stripeCustomerId, stripeInvoiceId } = order;
  if (!stripeAccountId || !stripeCustomerId || !stripeInvoiceId) return null;
  return { stripeAccountId, stripeCustomerId, stripeInvoiceId };
}

export function mapStripeStatus(stripeStatus: string): OrderStatus {
  if (stripeStatus === "paid" || stripeStatus === "void" || stripeStatus === "uncollectible") {
    return stripeStatus;
  }
  return "open";
}

/**
 * Build and send an order/invoice on the shop's connected Stripe account,
 * then persist the local order + line items. Fails closed: an unauthorized
 * creator, no connected charges-enabled account, no valid customer, or a Stripe
 * error all stop before any row is written (docs ADR 20260719-stripe-connect-orders).
 */
export async function createOrder(
  db: AppDb,
  input: NewOrderInput,
  invoicing: InvoicingProvider = invoicingProviderFromEnvironment(),
): Promise<CreateOrderOutcome> {
  // Answered before anything else, and re-read from `person_roles` rather than
  // taken from the caller: billing a diver is owner/manager work (H-20260724-staff-role-reach, ADR
  // 20260724-role-authorization), and an invoice that has left for a real
  // customer on the shop's own Stripe account is not something a later apology
  // recalls. Same fail-closed second layer `anonymizeDiver` keeps under the
  // erasure gate — the route above is expected to check too, but "the route
  // forgot" must not be enough.
  if (!(await canPerson(db, input.shopId, input.createdByPersonId, "manageOrders"))) {
    return { ok: false, reason: "not_authorized" };
  }
  return issueOrder(db, input, invoicing, { sendEmail: true });
}

type IssueOrderOptions = {
  /** Whether Stripe emails the invoice (see `CreateInvoiceRequest.sendEmail`). */
  sendEmail: boolean;
  daysUntilDue?: number;
  /**
   * The name to put on the Stripe customer, when it must not be the stored
   * one. A public form matched to an existing diver by email bills the name
   * the form was given, so typing someone's address never shows the stranger
   * the name the shop has on file for them.
   */
  customerName?: string;
  /**
   * The address to put on the Stripe customer, when the order's person holds
   * none: a public purchase recorded on a fresh person because the typed email
   * belongs to someone it may not be attached to (`createDiverPackageOrder`).
   */
  customerEmail?: string;
  /** How the order came to exist; `staff` unless a diver bought it online. */
  source?: "staff" | "public";
};

/**
 * Where the invoice's tax is worked out from, or null when the shop charges tax
 * and there is nowhere honest to work it out from. A demo shop with no usable
 * address bills itself; a real one is refused, because guessing a customer's
 * location computes the wrong jurisdiction's tax and presents it as fact
 * (`demoShopBillingAddress`).
 *
 * Keyed on *usable*, not on merely present: the staff form posts all six
 * fields on every submit, so an untouched tax fieldset arrives as an object
 * full of empty strings rather than as `undefined`. A presence check would see
 * that object, skip the fallback, and refuse the demo's own invoice — which is
 * exactly what it did.
 */
async function invoiceTaxBasis(
  db: DbExecutor,
  shopId: string,
  supplied: InvoiceCustomerAddress | undefined,
): Promise<{ tax: ChargeTax; customerAddress: InvoiceCustomerAddress | undefined } | null> {
  const tax = await getShopTax(db, shopId);
  const usable = isUsableInvoiceCustomerAddress(supplied) ? supplied : undefined;
  const customerAddress =
    usable ??
    (tax.taxEnabled ? ((await demoShopBillingAddress(db, shopId)) ?? undefined) : undefined);
  if (tax.taxEnabled && !isUsableInvoiceCustomerAddress(customerAddress)) return null;
  return { tax, customerAddress };
}

/**
 * What an order can be refused for before anyone is asked anything: its lines,
 * its description, and where its tax is worked out from. Read without writing,
 * so a public purchase can ask it before a person row exists.
 *
 * The currency is the shop's declared one (docs ADR 20260731-shop-currency),
 * not the connected account's and not a hardcoded "usd". Read once and used
 * for the amount bounds, the Stripe invoice, and the local order row, so the
 * three can never disagree — and snapshotted onto the order, which is evidence
 * of what was billed and must survive a later change to the shop setting.
 */
export async function orderPreconditions(
  db: DbExecutor,
  input: Pick<NewOrderInput, "shopId" | "lineItems" | "description" | "customerAddress">,
): Promise<
  | { ok: false; reason: "invalid" | "tax_location_required" }
  | {
      ok: true;
      currency: ShopCurrency;
      tax: ChargeTax;
      customerAddress: InvoiceCustomerAddress | undefined;
    }
> {
  if (input.lineItems.length === 0 || input.lineItems.length > MAX_LINE_ITEMS_PER_ORDER) {
    return { ok: false, reason: "invalid" };
  }
  if ((input.description?.length ?? 0) > MAX_ORDER_DESCRIPTION_LENGTH) {
    return { ok: false, reason: "invalid" };
  }
  const currency = await getShopCurrency(db, input.shopId);
  const maxUnitAmountCents = maxLineItemUnitAmountCents(currency);
  if (!input.lineItems.every((item) => lineItemIsValid(item, maxUnitAmountCents))) {
    return { ok: false, reason: "invalid" };
  }
  const taxBasis = await invoiceTaxBasis(db, input.shopId, input.customerAddress);
  if (!taxBasis) return { ok: false, reason: "tax_location_required" };
  return { ok: true, currency, ...taxBasis };
}

/**
 * Everything `createOrder` does after its authorization gate. Private on
 * purpose: the only two callers are `createOrder` (staff, gated by role) and
 * `createDiverPackageOrder` (a diver buying one package for themselves, gated
 * by the package being on sale and the line being priced from the row).
 */
export async function issueOrder(
  db: AppDb,
  input: NewOrderInput,
  invoicing: InvoicingProvider,
  options: IssueOrderOptions,
): Promise<CreateOrderOutcome> {
  const checked = await orderPreconditions(db, input);
  if (!checked.ok) return checked;
  const { currency, tax, customerAddress } = checked;

  const account = await getShopStripeAccount(db, input.shopId);
  if (!canAcceptPayments(account)) return { ok: false, reason: "not_connected" };
  const stripeAccountId = (account as NonNullable<typeof account>).stripeAccountId;

  const [customer] = await db
    .select({ id: people.id, fullName: people.fullName, email: people.email })
    .from(people)
    .where(and(eq(people.id, input.personId), eq(people.shopId, input.shopId)))
    .limit(1);
  const customerEmail = customer?.email ?? options.customerEmail;
  if (!customer || !customerEmail) return { ok: false, reason: "invalid" };

  if (input.bookingId) {
    // Bound to the invoiced person, not just the shop: when Stripe later
    // reports the invoice paid, setBookingPaymentIfNotFinal marks THIS
    // booking paid — linking diver A's order to diver B's booking would mark
    // B's seat paid off A's money.
    //
    // A seat on a rehearsal is never billed (ADR 20261012-rehearsal-departures):
    // the join reads its departure and refuses it like a foreign booking.
    const [booking] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .innerJoin(includingDeleted(tripsWithDeleted), eq(tripsWithDeleted.id, bookings.tripId))
      .where(
        and(
          eq(bookings.id, input.bookingId),
          eq(bookings.shopId, input.shopId),
          eq(bookings.personId, input.personId),
          notRehearsal(tripsWithDeleted),
        ),
      )
      .limit(1);
    if (!booking) return { ok: false, reason: "invalid" };
  }

  // Durable evidence this attempt exists, written and committed before
  // Stripe is ever called (CR-005) — a crash mid-attempt (e.g. after
  // finalize but before the local order row below) still leaves this row
  // for reconciliation instead of a Stripe invoice with no local trace.
  const intent = await startPaymentOperation(db, {
    shopId: input.shopId,
    kind: "invoice",
    bookingId: input.bookingId ?? undefined,
  });

  const result = await invoicing.createInvoice({
    stripeAccountId,
    customerEmail,
    customerName: options.customerName ?? customer.fullName,
    currency,
    ...tax,
    sendEmail: options.sendEmail,
    ...(options.daysUntilDue ? { daysUntilDue: options.daysUntilDue } : {}),
    customerAddress,
    lineItems: input.lineItems.map((item) => ({
      description: item.description,
      quantity: item.quantity,
      unitAmountCents: item.unitAmountCents,
    })),
    // Deterministic per-attempt key: a retry of this same intent converges
    // on the customer/items/invoice Stripe already created (CR-005).
    idempotencyKey: idempotencyKeyFor(intent.id),
  });
  if (result.status === "unanswered") {
    // The invoice may exist at Stripe: left `started`, marked, so the stuck
    // queue shows it to a human instead of a closed `failed` row hiding it.
    await markPaymentOperationUnanswered(db, intent.id);
    return { ok: false, reason: "stripe_failed" };
  }
  if (result.status !== "created") {
    await resolvePaymentOperation(db, intent.id, { status: "failed", errorMessage: result.status });
    return { ok: false, reason: "stripe_failed" };
  }
  // Durable the moment Stripe confirms the invoice exists — before the local
  // insert below that could still fail (CR-005).
  await recordPaymentOperationStripeObject(db, intent.id, result.stripeInvoiceId);

  const status = mapStripeStatus(result.stripeStatus);
  const now = nowDate();
  const passThroughCents = input.lineItems.reduce(
    (total, item) =>
      total + (item.kind === "pass_through_fee" ? item.quantity * item.unitAmountCents : 0),
    0,
  );

  const order = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(orders)
      .values({
        shopId: input.shopId,
        bookingId: input.bookingId ?? null,
        personId: customer.id,
        createdByPersonId: input.createdByPersonId,
        source: options.source ?? "staff",
        status,
        currency,
        totalCents: result.totalCents,
        passThroughCents,
        taxInclusive: tax.taxInclusive,
        taxCents: result.taxCents,
        amountPaidCents: status === "paid" ? result.totalCents : 0,
        description: input.description ?? null,
        stripeAccountId,
        stripeCustomerId: result.stripeCustomerId,
        stripeInvoiceId: result.stripeInvoiceId,
        hostedInvoiceUrl: result.hostedInvoiceUrl,
        invoicePdfUrl: result.invoicePdfUrl,
        finalizedAt: now,
        paidAt: status === "paid" ? now : null,
      })
      .returning();
    if (!created) throw new Error("createOrder: insert returned no row");
    await recordOrderCollection(tx, created.shopId, created.id);

    await tx.insert(orderLineItems).values(
      input.lineItems.map((item) => ({
        shopId: input.shopId,
        orderId: created.id,
        kind: item.kind,
        description: item.description,
        quantity: item.quantity,
        unitAmountCents: item.unitAmountCents,
        packageId: item.packageId ?? null,
      })),
    );

    // Same transaction as the order/line-item insert above, not a separate
    // write after commit — Stripe already reports this invoice paid, so a
    // crash here must not leave a "paid" order with an unpaid booking (CR-004).
    if (created.status === "paid" && created.bookingId) {
      await setBookingPaymentIfNotFinal(tx, {
        shopId: input.shopId,
        bookingId: created.bookingId,
        status: "paid",
        amountCents: created.totalCents,
        currency: created.currency,
        provider: "stripe",
        providerRef: created.stripeInvoiceId,
        receiptSource: { orderId: created.id },
        operation: "order_settled",
      });
    }
    if (created.status === "paid") {
      await grantPackageEntitlementsForPaidOrder(tx, {
        shopId: input.shopId,
        orderId: created.id,
        purchasedAt: created.paidAt ?? undefined,
      });
    }

    await enqueueOrderIntegrationEvent(tx, {
      shopId: input.shopId,
      orderId: created.id,
      eventType: created.status === "paid" ? "order.paid" : "order.created",
      idempotencyKey: `order:${created.id}:${created.status === "paid" ? "paid" : "created"}`,
      status: created.status,
      amountPaidCents: created.amountPaidCents,
      refundedCents: created.refundedCents,
    });

    return created;
  });
  await resolvePaymentOperation(db, intent.id, { status: "succeeded" });

  return { ok: true, order };
}
