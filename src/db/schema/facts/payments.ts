import type * as tables from "../payments";
import type { TableFactsOf } from "./table-facts";

export const paymentsFacts = {
  deals: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  divePackages: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  divePackageEntitlements: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
  },
  bookingPaymentEvents: { retention: "window", export: "file" },
  shopStripeAccounts: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: { excluded: "provider linkage, useless outside Stripe" },
  },
  orders: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
  },
  packageGifts: {
    retention: {
      outside: "which paid package order's dives went to whom, and when its email went",
    },
    export: {
      foldedInto: "dive_package_entitlements.csv: recipient `person_id` beside `order_id`",
    },
  },
  checkoutsOfEitherPurpose: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
  },
  paymentDisputes: {
    retention: {
      outside:
        "one mutable row per dispute, kept current by Stripe, not a trail (ADR 20261009-stripe-reversals-reach-diveday)",
    },
    export: {
      excluded: "Stripe's own record, mirrored here and exported from the shop's Stripe dashboard",
    },
  },
  stripePayouts: {
    retention: {
      outside:
        "one row per Stripe payout to the shop's bank: books, not a trail (ADR 20261012-payouts-reach-diveday)",
    },
    export: {
      excluded: "Stripe's own record, mirrored here and exported from the shop's Stripe dashboard",
    },
  },
  stripeRefundFailures: {
    retention: { outside: "a refund owed until it is refunded again: books, not a trail" },
    export: {
      excluded:
        "Stripe's record of a refund that bounced; the money it moved is on orders.csv and booking_checkouts.csv",
    },
  },
  orderLineItems: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
  },
  paymentOperationIntents: {
    retention: {
      outside:
        "an obligation deleted when it is discharged; a window would delete exactly the rows still owed",
    },
    export: { excluded: "internal reconciliation ledger, not a shop record" },
  },
} satisfies TableFactsOf<typeof tables>;
