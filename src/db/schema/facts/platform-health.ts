import type * as tables from "../platform-health";
import type { TableFactsOf } from "./table-facts";

export const platformHealthFacts = {
  platformSignals: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: { excluded: "scheduler machinery, not portable shop data" },
    erasure: {
      outside:
        "one row per DiveDay check or cron job: when it last ran, a count and a reason code, no shop and no person",
    },
  },
} satisfies TableFactsOf<typeof tables>;
