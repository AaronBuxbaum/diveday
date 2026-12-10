/**
 * **The payments module's door**: Stripe: checkout, Connect, customers, invoicing, payouts,
 * promotions, settlement, refunds and the webhook, behind one door. The Stripe key, client and
 * request-log helpers are exported too. Code outside `src/lib/money/payments` imports from here, so
 * a sibling can be split or merged without a repo-wide edit; `scripts/check-architecture.mjs`
 * refuses a deep import.
 */
export * from "@/lib/money/payments/checkout";
export * from "@/lib/money/payments/connect";
export * from "@/lib/money/payments/customers";
export * from "@/lib/money/payments/erasure-failure";
export * from "@/lib/money/payments/invoicing";
export * from "@/lib/money/payments/payment-sources";
export * from "@/lib/money/payments/promotions";
export * from "@/lib/money/payments/settlement";
export * from "@/lib/money/payments/stripe-client";
export * from "@/lib/money/payments/stripe-keys";
export * from "@/lib/money/payments/stripe-request-log";
export * from "./customer-address-form";
export * from "./payout-event";
export * from "./payout-summary";
export * from "./refund-failure-reason";
export * from "./stripe-events";
export * from "./stripe-objects";
export * from "./stripe-webhook-handlers";
export * from "./webhook";
