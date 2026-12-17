import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import {
  checkoutBookingsOfEitherPurpose,
  checkoutsOfEitherPurpose,
  orderLineItems,
  orders,
} from "@/db/schema/index";
import { REDACTED_TEXT } from "@/features/records/anonymization";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import { logFuzzyMatch } from "@/features/records/anonymize/names";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";

/** The Stripe objects a checkout sweep's redaction orphaned, shared by both sweeps. */
const CHECKOUT_PROCESSOR_HANDLES = {
  id: checkoutsOfEitherPurpose.id,
  stripeAccountId: checkoutsOfEitherPurpose.stripeAccountId,
  stripeSessionId: checkoutsOfEitherPurpose.stripeSessionId,
  stripeCustomerId: checkoutsOfEitherPurpose.stripeCustomerId,
} as const;

type SessionProcessorHandles = {
  stripeAccountId: string;
  stripeSessionId: string;
  stripeCustomerId: string | null;
};

/**
 * The session is always owed (no Stripe call rewrites its customer details); the Customer only when Stripe
 * minted one (`customer_creation: "if_required"`).
 */
function pushSessionTargets(
  targets: ProcessorErasureTargetInput[],
  rows: SessionProcessorHandles[],
): void {
  for (const row of rows) {
    targets.push({
      target: "stripe_checkout_session_snapshot",
      externalId: row.stripeSessionId,
      stripeAccountId: row.stripeAccountId,
    });
    if (row.stripeCustomerId) {
      targets.push({
        target: "stripe_customer",
        externalId: row.stripeCustomerId,
        stripeAccountId: row.stripeAccountId,
      });
    }
  }
}

export async function scrubOrders(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  const processorTargets: ProcessorErasureTargetInput[] = [];
  // The Stripe ids stay: they make the processor-side work findable. The hosted invoice page and PDF are
  // public URLs rendering the customer's name and email, so they go.
  const orderRows = await tx
    .select({
      id: orders.id,
      stripeAccountId: orders.stripeAccountId,
      stripeCustomerId: orders.stripeCustomerId,
      stripeInvoiceId: orders.stripeInvoiceId,
    })
    .from(orders)
    .where(and(eq(orders.shopId, shopId), eq(orders.personId, personId)));
  await tx
    .update(orders)
    // Staff free text that can name third parties; the export excludes it for that reason.
    .set({
      hostedInvoiceUrl: null,
      invoicePdfUrl: null,
      description: null,
      counterReceipt: sql`case when ${orders.counterReceipt} is null then null else jsonb_set(${orders.counterReceipt}, '{reference}', 'null'::jsonb) end`,
    })
    .where(and(eq(orders.shopId, shopId), eq(orders.personId, personId)));
  // A room charge must name a room, so redacted; the hotel is the shop's own account and stays.
  await tx
    .update(orders)
    .set({ roomNumber: REDACTED_TEXT })
    .where(
      and(eq(orders.shopId, shopId), eq(orders.personId, personId), isNotNull(orders.roomNumber)),
    );

  // The per-line half of the same text.
  const orderIds = orderRows.map((row) => row.id);
  if (orderIds.length > 0) {
    // NOT NULL, so redacted.
    await tx
      .update(orderLineItems)
      .set({ description: REDACTED_TEXT })
      .where(
        and(
          eq(orderLineItems.shopId, shopId),
          inArray(orderLineItems.orderId, orderIds),
          ne(orderLineItems.description, REDACTED_TEXT),
        ),
      );
  }

  // Stripe objects join the erasure ledger (ADR 20260803-processor-erasure-obligations): customers DiveDay
  // deletes after commit, invoices the shop clears through Stripe. Each order's own `stripe_account_id`
  // travels with the entry.
  for (const row of orderRows) {
    // A counter-paid order has nothing at Stripe (ADR 20261009-counter-payments).
    if (!row.stripeAccountId || !row.stripeCustomerId || !row.stripeInvoiceId) continue;
    processorTargets.push({
      target: "stripe_customer",
      externalId: row.stripeCustomerId,
      stripeAccountId: row.stripeAccountId,
    });
    processorTargets.push({
      target: "stripe_invoice_snapshot",
      externalId: row.stripeInvoiceId,
      stripeAccountId: row.stripeAccountId,
    });
  }
  return processorTargets;
}

export async function scrubCheckoutAddresses(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, bookingIds, owned } = ctx;
  const processorTargets: ProcessorErasureTargetInput[] = [];
  // `booking_checkouts.customer_email` has no `person_id`, and an open checkout would otherwise get a
  // recovery email at the address the shop just destroyed. It is the submitter's address, so the sweeps
  // are asymmetric:
  //   1. By address: this diver's address is theirs whoever the checkout covers. Address and hosted page
  //      both nulled; a co-traveller reusing the session falls through to a fresh one.
  //   2. By booking, only when the checkout covers nothing but this diver's seats (an address changed
  //      since). A mixed party's address is likely a live third party's and stays.
  // Blanked, not expired: an expired row would make `markCheckoutPaidBySessionId` refuse a real capture.
  if (ctx.email) {
    const byAddress = await tx
      .update(checkoutsOfEitherPurpose)
      .set({ customerEmail: null, checkoutUrl: null })
      .where(
        and(
          eq(checkoutsOfEitherPurpose.shopId, shopId),
          sql`lower(${checkoutsOfEitherPurpose.customerEmail}) = ${ctx.email.toLowerCase()}`,
        ),
      )
      .returning(CHECKOUT_PROCESSOR_HANDLES);
    pushSessionTargets(processorTargets, byAddress);
    logFuzzyMatch(ctx, "booking_checkout_customer_email", byAddress.length);
  }
  if (owned) {
    const bookingIdSet = new Set(bookingIds);
    // A tip is always a sole occupant, so its hosted page goes with the fare's.
    const covering = await tx
      .selectDistinct({ checkoutId: checkoutBookingsOfEitherPurpose.checkoutId })
      .from(checkoutBookingsOfEitherPurpose)
      .where(
        and(
          eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
          inArray(checkoutBookingsOfEitherPurpose.bookingId, bookingIds),
        ),
      );
    if (covering.length > 0) {
      const coveringIds = covering.map((row) => row.checkoutId);
      const allLinks = await tx
        .select({
          checkoutId: checkoutBookingsOfEitherPurpose.checkoutId,
          bookingId: checkoutBookingsOfEitherPurpose.bookingId,
        })
        .from(checkoutBookingsOfEitherPurpose)
        // Shop-scoped so the rule holds by inspection.
        .where(
          and(
            eq(checkoutBookingsOfEitherPurpose.shopId, shopId),
            inArray(checkoutBookingsOfEitherPurpose.checkoutId, coveringIds),
          ),
        );
      const soleOccupant = coveringIds.filter((checkoutId) =>
        allLinks
          .filter((link) => link.checkoutId === checkoutId)
          .every((link) => bookingIdSet.has(link.bookingId)),
      );
      if (soleOccupant.length > 0) {
        // A separate read, not a `returning()` filtered on a non-null address: the sweep above may have nulled
        // it, and the row must still lose its URL and raise its obligation.
        const soleOccupantRows = await tx
          .select({
            ...CHECKOUT_PROCESSOR_HANDLES,
            customerEmail: checkoutsOfEitherPurpose.customerEmail,
            checkoutUrl: checkoutsOfEitherPurpose.checkoutUrl,
          })
          .from(checkoutsOfEitherPurpose)
          .where(
            and(
              eq(checkoutsOfEitherPurpose.shopId, shopId),
              inArray(checkoutsOfEitherPurpose.id, soleOccupant),
            ),
          );
        pushSessionTargets(processorTargets, soleOccupantRows);
        await tx
          .update(checkoutsOfEitherPurpose)
          // The hosted page goes with the address; this sweep's row is the changed-address one.
          .set({ customerEmail: null, checkoutUrl: null })
          .where(
            and(
              eq(checkoutsOfEitherPurpose.shopId, shopId),
              inArray(checkoutsOfEitherPurpose.id, soleOccupant),
            ),
          );
        logFuzzyMatch(
          ctx,
          "booking_checkout_sole_occupant",
          soleOccupantRows.filter((row) => row.customerEmail !== null || row.checkoutUrl !== null)
            .length,
        );
      }
    }
  }
  return processorTargets;
}
