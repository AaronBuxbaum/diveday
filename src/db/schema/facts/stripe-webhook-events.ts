import type * as tables from "../stripe-webhook-events";
import type { TableFactsOf } from "./table-facts";

export const stripeWebhookEventsFacts = {
  stripeWebhookEvents: {
    retention: "window",
    export: { excluded: "provider webhook-delivery ledger, not a shop record" },
    erasure: { outside: "the platform's delivery ledger, pruned by retention; no payload" },
  },
} satisfies TableFactsOf<typeof tables>;
