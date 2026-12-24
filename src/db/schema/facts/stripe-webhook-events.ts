import type * as tables from "../stripe-webhook-events";
import type { TableFactsOf } from "./table-facts";

export const stripeWebhookEventsFacts = {
  stripeWebhookEvents: {
    retention: "window",
    export: { excluded: "provider webhook-delivery ledger, not a shop record" },
  },
} satisfies TableFactsOf<typeof tables>;
