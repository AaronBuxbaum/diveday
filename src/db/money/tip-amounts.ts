import { sql } from "drizzle-orm";

import { tipCheckouts } from "@/db/schema";

/**
 * What a completed tip came to: Stripe's own settled figure, else the amount
 * the diver chose (the two agree for a tip, which no promotion discounts).
 * What the diver paid, refunds not taken off: the data export's figure.
 */
export const tipAmountCents = sql<number>`coalesce(${tipCheckouts.settledTotalCents}, ${tipCheckouts.totalCents})`;

/**
 * What the shop still holds of a completed tip: {@link tipAmountCents} less
 * what Stripe has reversed off it, by a refund or a lost dispute
 * (`booking_checkouts.refunded_cents`). The figure every split,
 * sheet and total of tips adds up; never below zero.
 */
export const tipNetCents = sql<number>`greatest(coalesce(${tipCheckouts.settledTotalCents}, ${tipCheckouts.totalCents}) - ${tipCheckouts.refundedCents}, 0)`;
