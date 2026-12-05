import { z } from "zod";
import { fromStripeAmount } from "@/lib/money/payments/stripe-amounts";

/** The Stripe objects the webhook reads most, and the reads every handler shares. */

export const invoiceObjectSchema = z.object({
  id: z.string().min(1),
  amount_paid: z.number().int().optional(),
  // Every amount on the invoice counts in this (src/lib/money/payments/stripe-amounts.ts).
  currency: z.string().min(3).max(3).nullable().optional(),
  // True on the echo of a counter settle (`recordPaymentOnOpenOrder`).
  paid_out_of_band: z.boolean().optional(),
  total_tax_amounts: z
    .array(z.object({ amount: z.number().int().nonnegative() }))
    .nullable()
    .optional(),
  total_taxes: z
    .array(z.object({ amount: z.number().int().nonnegative() }))
    .nullable()
    .optional(),
});

export const checkoutSessionObjectSchema = z.object({
  id: z.string().min(1),
  payment_status: z.string().optional(),
  // Stripe's session lifecycle, read to recognise a no-cost order.
  status: z.string().optional(),
  // What the session actually settled for, after any discount Stripe applied.
  // Optional/nullable so a fixture or an unusual payload without it still
  // parses — the completion then falls back to the amounts DiveDay asked for
  // rather than recording nothing collected.
  amount_total: z.number().int().nullable().optional(),
  // The currency `amount_total` is in. The party receipt reads the figure back
  // to a person and sends nothing when this is not the checkout's own.
  currency: z.string().min(3).max(3).nullable().optional(),
  total_details: z
    .object({ amount_tax: z.number().int().nonnegative().nullable().optional() })
    .nullable()
    .optional(),
  // The `cus_…` Stripe created for this session, string or expanded object.
  // Null on a session Stripe never minted a Customer for (`customer_creation:
  // "if_required"`), which is every abandoned one.
  customer: z
    .union([z.string().min(1), z.object({ id: z.string().min(1) })])
    .nullable()
    .optional(),
  // The PaymentIntent the session settled through — string or expanded. A
  // later refund or dispute names only this (ADR
  // 20261009-stripe-reversals-reach-diveday).
  payment_intent: z
    .union([z.string().min(1), z.object({ id: z.string().min(1) })])
    .nullable()
    .optional(),
});

/**
 * A Stripe figure in DiveDay's stored unit (src/lib/money/payments/stripe-amounts.ts).
 * Absent stays absent, null stays null: the completion reads each differently.
 */
export function inShopUnits<T extends null | undefined>(
  amount: number | T,
  currency: string | null | undefined,
): number | T {
  if (amount === null || amount === undefined || !currency) return amount;
  return fromStripeAmount(amount, currency);
}

/** A string-or-expanded Stripe reference, as its id. */
export function idOf(ref: string | { id: string } | null | undefined): string | null {
  if (!ref) return null;
  return typeof ref === "string" ? ref : ref.id;
}
