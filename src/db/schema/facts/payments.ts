import type * as deals from "../deals";
import type * as divePackagePurchases from "../dive-package-purchases";
import type * as divePackages from "../dive-packages";
import type * as orders from "../orders";
import type * as payments from "../payments";
import type * as stripeAccounts from "../stripe-accounts";
import type { TableFactsOf } from "./table-facts";

export const paymentsFacts = {
  deals: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    exportFiles: ["shop_promo_codes.csv", "trip_last_minute_promos.csv"],
    exportWithout: {
      stripeCouponId: "provider linkage, useless outside this Stripe account",
      stripePromotionCodeId: "provider linkage, useless outside this Stripe account",
    },
    erasure: {
      kept: "a discount the shop published: a shop-wide code's window and ceiling, or a last-minute deal on a departure and how many people it reached. The addresses it reached are on the interest rows, which the erasure redacts",
    },
    people: {
      createdByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who wrote the code or sent the deal",
      },
    },
  },
  divePackages: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: { kept: "the shop’s price list of multi-dive packages" },
    people: {
      createdByPersonId: { kind: "actor", merge: "leave", why: "who wrote the package" },
    },
  },
  divePackageEntitlements: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
    erasure: {
      kept: "ids, a consumption timestamp and an expiry — how many dives of a package are left, which is the shop’s own balance",
    },
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "keep",
        eraseWhy: "the shop's own balance of a package: ids, a consumption time and an expiry",
        export: "own",
      },
    },
  },
  bookingPaymentEvents: {
    retention: "window",
    export: "file",
    exportWithout: {
      createdAt: "when DiveDay wrote the row; `occurred_at` is when the money moved",
      seq: "a database-wide tiebreak whose gaps count other shops' rows",
    },
    erasure: "swept",
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who marked the payment by hand" },
    },
  },
  shopStripeAccounts: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: { excluded: "provider linkage, useless outside Stripe" },
    erasure: { outside: "the shop’s Connect account and what it is enabled for" },
  },
  orders: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
    exportWithout: {
      stripeAccountId: "provider linkage, useless outside this Stripe account",
      stripeCustomerId: "provider linkage, useless outside this Stripe account",
      stripePaymentIntentId:
        "provider linkage, useless outside this Stripe account (ADR 20261009-stripe-reversals-reach-diveday)",
      counterClaimedAt:
        "a lock for one Stripe round trip, null on every settled row (ADR 20261009-counter-payments)",
      autoVoidFailedAt: "the nightly void sweep's retry state",
      autoVoidFailures: "the nightly void sweep's retry state",
    },
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubOrders",
        export: "own",
      },
      createdByPersonId: { kind: "actor", merge: "leave", why: "who took the order" },
    },
  },
  packageGifts: {
    retention: {
      outside: "which paid package order's dives went to whom, and when its email went",
    },
    export: {
      foldedInto: "dive_package_entitlements.csv: recipient `person_id` beside `order_id`",
    },
    erasure: {
      kept: "which order was a gift, which person got the dives and the date the mail went out, by id only; the recipient's name and email live on the person row, which the erasure clears, and the dives themselves follow the package entitlement rules (ADR 20260822-a-package-is-entitlements-not-money)",
    },
    people: {
      recipientPersonId: {
        kind: "subject",
        merge: "move",
        erase: "keep",
        eraseWhy: "ids and a send date: the gift's order and when its mail went",
        export: "withheld",
        exportWhy: "ids and a send date; the dives it gave are exported as entitlements",
      },
    },
  },
  checkoutsOfEitherPurpose: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
    exportWithout: {
      collectionNeedsReview: "an internal billing hold; the source amounts are exported",
      dealId: "written as promo_code_id or trip_promo_id by its deal's kind",
      stripeAccountId: "provider linkage, useless outside this Stripe account",
      stripeCustomerId: "provider linkage, useless outside this Stripe account",
      checkoutUrl: "a Stripe Checkout link that stops working when its session expires",
      stripePaymentIntentId: "provider linkage, useless outside this Stripe account",
    },
    erasure: "swept",
  },
  paymentDisputes: {
    retention: {
      outside:
        "one mutable row per dispute, kept current by Stripe, not a trail (ADR 20261009-stripe-reversals-reach-diveday)",
    },
    export: {
      excluded: "Stripe's own record, mirrored here and exported from the shop's Stripe dashboard",
    },
    erasure: {
      kept: "a card dispute's amount, status and evidence deadline, pointing at its order or checkout by id with no name, address or free text; the diver is reached through that order or checkout, which the erasure redacts (ADR 20261009-stripe-reversals-reach-diveday)",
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
    erasure: {
      outside:
        "the shop’s own money leaving its Connect account for its bank: one row per Stripe payout, its amount, fees and the days it covers. No diver is named on a payout; the payments it settles are censused on their orders",
    },
  },
  stripeRefundFailures: {
    retention: { outside: "a refund owed until it is refunded again: books, not a trail" },
    export: {
      excluded:
        "Stripe's record of a refund that bounced; the money it moved is on orders.csv and booking_checkouts.csv",
    },
    erasure: {
      kept: "a refund Stripe reported failed or canceled: an amount, Stripe's status and reason codes (the reason narrowed at the webhook to Stripe's documented words by `refundFailureReasonOf`, anything else `unknown`), and the order, checkout or seat it reverses, by id, with no name, address or free text; the diver is reached through that order or checkout, which the erasure redacts (issue #2291)",
    },
  },
  orderLineItems: {
    retention: { outside: "the shop's own books; the payment trail beside them holds the window" },
    export: "file",
    exportWithout: {
      id: "a surrogate id that says nothing its other columns do not",
    },
    erasure: "swept",
  },
  paymentOperationIntents: {
    retention: {
      outside:
        "an obligation deleted when it is discharged; a window would delete exactly the rows still owed",
    },
    export: { excluded: "internal reconciliation ledger, not a shop record" },
    erasure: {
      kept: 'a Stripe object id and a status word. Every writer passes a status or a fixed sentence — `session.status`, `result.status`, "booking already has an active checkout attempt" — so `error_message` never carries provider prose about a person',
    },
    people: {
      markedHandledByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer marked held money handled",
      },
    },
  },
} satisfies TableFactsOf<
  typeof deals &
    typeof divePackages &
    typeof divePackagePurchases &
    typeof orders &
    typeof payments &
    typeof stripeAccounts
>;
