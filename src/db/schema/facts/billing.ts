import type * as tables from "../billing";
import type { TableFactsOf } from "./table-facts";

export const billingFacts = {
  shopSubscriptions: {
    retention: {
      outside:
        "the subscription as it is now, updated in place by the billing webhook (ADR 20261007-subscription-billing)",
    },
    export: {
      excluded:
        "DiveDay's own billing of the shop; the invoices are Stripe's, emailed to the owner",
    },
  },
  pricingVolumeStatements: {
    retention: {
      outside:
        "a percent-plan shop's closed month, the books behind a fee (ADR 20261108-configured-pricing)",
    },
    export: {
      excluded:
        "DiveDay's own billing of the shop; the invoices are Stripe's, emailed to the owner",
    },
  },
  collectionEntries: {
    retention: {
      unbounded:
        "The immutable evidence behind shop billing and credits; removing a lot could erase an outstanding refund credit. ADR 20261110-recorded-collections-own-billing.",
    },
    export: { excluded: "DiveDay fee evidence; source receipts are in the shop export" },
  },
} satisfies TableFactsOf<typeof tables>;
