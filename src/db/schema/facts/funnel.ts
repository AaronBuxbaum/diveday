import type * as tables from "../funnel";
import type { TableFactsOf } from "./table-facts";

export const funnelFacts = {
  setupRequests: {
    retention: "window",
    export: {
      excluded:
        "DiveDay's own funnel and activation bookkeeping, not a shop record (ADR 20261007-founder-metrics)",
    },
  },
  demoEntries: {
    retention: "window",
    export: {
      excluded:
        "DiveDay's own funnel and activation bookkeeping, not a shop record (ADR 20261007-founder-metrics)",
    },
  },
  demoPreviews: {
    retention: "window",
    export: {
      excluded:
        "DiveDay's own funnel and activation bookkeeping, not a shop record (ADR 20261007-founder-metrics)",
    },
  },
  shopMilestones: {
    retention: {
      outside: "one row per shop and milestone, written once, so it does not grow with time",
    },
    export: {
      excluded:
        "DiveDay's own funnel and activation bookkeeping, not a shop record (ADR 20261007-founder-metrics)",
    },
  },
} satisfies TableFactsOf<typeof tables>;
