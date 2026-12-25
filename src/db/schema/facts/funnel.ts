import type * as tables from "../funnel";
import type { TableFactsOf } from "./table-facts";

export const funnelFacts = {
  setupRequests: {
    retention: "window",
    export: {
      excluded:
        "DiveDay's own funnel and activation bookkeeping, not a shop record (ADR 20261007-founder-metrics)",
    },
    erasure: {
      outside:
        "a shop owner asking DiveDay to set them up: their name, address and phone, sent to DiveDay rather than to any shop. A diver is never on it. It leaves by `deleteSetupRequestsByEmail` / `deleteSetupRequestsByPhone` when that owner asks DiveDay to forget them",
    },
  },
  demoEntries: {
    retention: "window",
    export: {
      excluded:
        "DiveDay's own funnel and activation bookkeeping, not a shop record (ADR 20261007-founder-metrics)",
    },
    erasure: { outside: "someone opening the demo: a source, a role and a time, and no person" },
  },
  demoPreviews: {
    retention: "window",
    export: {
      excluded:
        "DiveDay's own funnel and activation bookkeeping, not a shop record (ADR 20261007-founder-metrics)",
    },
    erasure: {
      outside:
        "a demo built for one prospect shop and whether its link was opened: a business name, a website and times, and no person",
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
    erasure: {
      outside:
        "when a shop reached a step of getting started, and whether a stall alert went out. A shop and a date, no diver",
    },
  },
} satisfies TableFactsOf<typeof tables>;
