import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import type { AppTransaction } from "@/db/client";
import {
  bookingCheckoutBookings,
  bookingCheckouts,
  orderLineItems,
  orders,
} from "@/db/schema/index";
import { REDACTED_TEXT } from "@/features/records/anonymization";
import type { ScrubSectionContext } from "@/features/records/anonymize/context";
import { logFuzzyMatch } from "@/features/records/anonymize/names";
import type { ProcessorErasureTargetInput } from "@/features/records/processor-erasure";

/**
 * What a `booking_checkouts` sweep has to hand back beside the row id: the
 * Stripe objects the redaction just orphaned. Shared by both sweeps so neither
 * can drift into returning less than the ledger needs.
 */
export const CHECKOUT_PROCESSOR_HANDLES = {
  id: bookingCheckouts.id,
  stripeAccountId: bookingCheckouts.stripeAccountId,
  stripeSessionId: bookingCheckouts.stripeSessionId,
  stripeCustomerId: bookingCheckouts.stripeCustomerId,
} as const;

/**
 * The three columns a Checkout Session row carries at Stripe, on a fare's
 * checkout and a tip's alike (one table).
 */
export type SessionProcessorHandles = {
  stripeAccountId: string;
  stripeSessionId: string;
  stripeCustomerId: string | null;
};

/**
 * Turn rows that hold a Checkout Session into ledger entries — the one rule
 * for both tables that have one, so neither can drift from the other. The
 * session is always owed — no Stripe call rewrites
 * `customer_email`/`customer_details` on a Checkout Session, so it is a manual
 * discharge like an invoice snapshot — and the Customer only when Stripe
 * actually minted one, because sessions are opened with `customer_creation:
 * "if_required"` and an obligation naming an object that never existed is an
 * owner chasing nothing.
 */
export function pushSessionTargets(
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

/** The erasure's "orders" sweep. */
export async function scrubOrders(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, personId } = ctx;
  const processorTargets: ProcessorErasureTargetInput[] = [];
  // `stripe_customer_id` and `stripe_invoice_id` are pointers into the shop's
  // own Stripe account (null only on an order paid at the counter) and stay on
  // the row — the local record of which
  // objects the order maps to is what makes the processor-side work findable at
  // all. What this statement closes is the pair of hosted document links:
  // Stripe's hosted invoice page and invoice PDF are publicly reachable URLs
  // that render the customer's name and email, so leaving them here leaves the
  // diver's details one click away from an "erased" record.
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
    // `description` goes with them. It is staff-typed free text on the invoice
    // form, and this repository already treats it as third-party-naming
    // elsewhere: `src/db/export/index.ts` excludes it from both bundles' order files
    // with that reason written at the exclusion, and `diver-export.test.ts`
    // pins the header with a seeded "Split with <name>'s buddy this trip".
    // Excluded from an export and left on the row after an erasure is not a
    // consistent answer (found by a `security-reviewer` pass).
    .set({
      hostedInvoiceUrl: null,
      invoicePdfUrl: null,
      description: null,
      counterReceipt: sql`case when ${orders.counterReceipt} is null then null else jsonb_set(${orders.counterReceipt}, '{reference}', 'null'::jsonb) end`,
    })
    .where(and(eq(orders.shopId, shopId), eq(orders.personId, personId)));
  // The room a room charge went to placed this
  // diver in one hotel room on one night. Redacted rather than cleared, since a
  // room charge must name a room; the hotel stays, being the shop's own
  // account with the front desk and what the month's total is grouped by.
  await tx
    .update(orders)
    .set({ roomNumber: REDACTED_TEXT })
    .where(
      and(eq(orders.shopId, shopId), eq(orders.personId, personId), isNotNull(orders.roomNumber)),
    );

  // The per-line half of the same text, on the same form, carried out of the
  // shop under the same exclusion.
  const orderIds = orderRows.map((row) => row.id);
  if (orderIds.length > 0) {
    // NOT NULL, so redacted rather than cleared — the same shape
    // the `activity_events` names take for the same reason.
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

  // Everything those orders point at *at Stripe* joins the erasure ledger (ADR
  // 20260803-processor-erasure-obligations): the customer objects, which
  // DiveDay deletes itself once this transaction commits, and the finalized
  // invoices, whose name/email snapshot no API rewrites and which the shop
  // clears through Stripe's own data-deletion request. Each order's own
  // `stripe_account_id` travels with the entry rather than the shop's current
  // account, the same discipline `refundOrder` uses.
  for (const row of orderRows) {
    // An order paid at the counter (cash, the shop's own card machine) has no
    // Stripe ids and nothing at Stripe to erase (ADR 20261009-counter-payments).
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

/** The erasure's "the checkout's own copy of the diver's address" sweep. */
export async function scrubCheckoutAddresses(
  tx: AppTransaction,
  ctx: ScrubSectionContext,
): Promise<ProcessorErasureTargetInput[]> {
  const { shopId, bookingIds, owned } = ctx;
  const processorTargets: ProcessorErasureTargetInput[] = [];
  // `booking_checkouts.customer_email` is the same class of un-normalized PII
  // as the send queue below — a durable address with no `person_id` to sweep
  // on — and it is worse than a stale column. Erasure cancels no booking and
  // settles no payment, so an erased diver with an open, unexpired checkout on
  // a future trip is still a live candidate for `sendDueCheckoutRecoveries`
  // (src/features/money/checkout-recovery/store.ts): none of its disqualifiers — cancelled trip,
  // cancelled booking, settled payment, departed trip — fires, and the next
  // daily cron tick would email the address the shop has just told the diver
  // it destroyed.
  //
  // The column holds the *submitter's* address (the schema notes that there is
  // no lead marker on `booking_checkout_bookings`, so the purchaser cannot be
  // re-derived from the join). The party case therefore cuts both ways, and
  // the two sweeps are deliberately asymmetric:
  //
  //   1. **By address.** Both callers of `startBookingCheckout` pass a
  //      `people.email`, so a stored address equal to this diver's is theirs,
  //      whoever the checkout covers — including a party they paid for but
  //      hold no seat on, which the booking join cannot see at all. Address
  //      and hosted page both nulled, unconditionally: the page is the same
  //      Stripe object rendering the same customer, on the same reasoning
  //      that nulls `orders.hosted_invoice_url`, so a copy of
  //      that URL is a durable pointer at the address this statement just
  //      destroyed. Nulling only the address here left exactly one row
  //      standing — the party checkout, the one the join cannot reach by any
  //      other handle — and `startBookingCheckout` hands an unexpired
  //      `pending` row's `checkout_url` to whoever starts checkout on those
  //      same bookings next, so a co-traveller could be handed the page
  //      minted with the erased diver's address. Co-travellers
  //      on that party lose the hosted link and the recovery nudge; the reuse
  //      branch sees a null URL, falls through and mints them a fresh
  //      session, and staff can quote one too. That is a cost of erasure, not
  //      a reason to leave the address standing.
  //
  //   2. **By booking, but only when the checkout covers nothing but this
  //      diver's own seats.** This reaches an address that is theirs yet no
  //      longer on their person row — they changed it after checking out — for
  //      which the join is the only handle. It stops at a mixed party on
  //      purpose: an address that survived sweep 1 on a checkout covering
  //      other divers is, as far as this row can tell, some live third party's,
  //      and blanking it would destroy a bystander's contact detail and take
  //      the rest of the party's payment link with it to erase an address that
  //      is very likely not the erased diver's at all.
  //
  // Not expired, only blanked. Marking a locally-`expired` row while Stripe's
  // hosted session is still open would make `markCheckoutPaidBySessionId`
  // refuse a completion that genuinely captured money (see its
  // `paid_disqualified` branch), which is a worse failure than an unpaid row
  // that lingers. With no address the recovery scan cannot send at all, and
  // the row leaves the candidate pool on its own once the session expires or
  // the trip departs.
  if (ctx.email) {
    const byAddress = await tx
      .update(bookingCheckouts)
      // diveday:any-checkout-purpose: erasure reaches a diver's fares and tips alike
      .set({ customerEmail: null, checkoutUrl: null })
      .where(
        and(
          eq(bookingCheckouts.shopId, shopId),
          sql`lower(${bookingCheckouts.customerEmail}) = ${ctx.email.toLowerCase()}`,
        ),
      )
      .returning(CHECKOUT_PROCESSOR_HANDLES);
    pushSessionTargets(processorTargets, byAddress);
    logFuzzyMatch(ctx, "booking_checkout_customer_email", byAddress.length);
  }
  if (owned) {
    const bookingIdSet = new Set(bookingIds);
    // Every purpose: a post-trip tip is a checkout covering exactly this
    // diver's one seat, so it is always a sole occupant below, and its hosted
    // page (minted with `customer_email` off this diver's `people.email`) goes
    // with the fare's.
    const covering = await tx
      .selectDistinct({ checkoutId: bookingCheckoutBookings.checkoutId })
      .from(bookingCheckoutBookings)
      // diveday:any-checkout-purpose: erasure reaches a diver's fares and tips alike
      .where(
        and(
          eq(bookingCheckoutBookings.shopId, shopId),
          inArray(bookingCheckoutBookings.bookingId, bookingIds),
        ),
      );
    if (covering.length > 0) {
      const coveringIds = covering.map((row) => row.checkoutId);
      const allLinks = await tx
        .select({
          checkoutId: bookingCheckoutBookings.checkoutId,
          bookingId: bookingCheckoutBookings.bookingId,
        })
        .from(bookingCheckoutBookings)
        // diveday:any-checkout-purpose: erasure reaches a diver's fares and tips alike
        // Shop-scoped like every other read in this file. A checkout's links
        // are same-shop by construction and `coveringIds` was itself resolved
        // under the shop scope, so this changes no result today — it is here so
        // the rule holds by inspection rather than by argument.
        .where(
          and(
            eq(bookingCheckoutBookings.shopId, shopId),
            inArray(bookingCheckoutBookings.checkoutId, coveringIds),
          ),
        );
      const soleOccupant = coveringIds.filter((checkoutId) =>
        allLinks
          .filter((link) => link.checkoutId === checkoutId)
          .every((link) => bookingIdSet.has(link.bookingId)),
      );
      if (soleOccupant.length > 0) {
        // The read is separate from the UPDATE on purpose, and it was not
        // academic: the UPDATE used to filter
        // `isNotNull(customer_email)` and take its ledger entries from
        // `returning()`, so a row whose address was already gone contributed
        // neither an obligation nor a redaction. Both halves were wrong. The
        // ledger half is the latent one — `startBookingCheckout` takes a
        // non-null address, so today only the sweep above nulls the column and
        // it raised the obligation already, which folds on the same key — and
        // it stops being latent the day the column is nullable at write. The redaction half was reachable at once: the sweep above
        // runs first and nulls the address on this diver's own checkout, which
        // then failed the filter here and kept its `checkout_url`.
        const soleOccupantRows = await tx
          .select({
            ...CHECKOUT_PROCESSOR_HANDLES,
            customerEmail: bookingCheckouts.customerEmail,
            checkoutUrl: bookingCheckouts.checkoutUrl,
          })
          .from(bookingCheckouts)
          // diveday:any-checkout-purpose: erasure reaches a diver's fares and tips alike
          .where(
            and(eq(bookingCheckouts.shopId, shopId), inArray(bookingCheckouts.id, soleOccupant)),
          );
        pushSessionTargets(processorTargets, soleOccupantRows);
        await tx
          .update(bookingCheckouts)
          // diveday:any-checkout-purpose: erasure reaches a diver's fares and tips alike
          // The hosted page goes with the address: it is the same Stripe object
          // rendering the same customer, on the same reasoning that nulls
          // `orders.hosted_invoice_url`. Not redundant with the
          // sweep above now that it nulls the URL too — the row this one exists
          // for is the changed-address one, which that sweep never matched.
          .set({ customerEmail: null, checkoutUrl: null })
          .where(
            and(eq(bookingCheckouts.shopId, shopId), inArray(bookingCheckouts.id, soleOccupant)),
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
