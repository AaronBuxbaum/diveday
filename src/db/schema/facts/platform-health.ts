import type * as tables from "../platform-health";
import type { TableFactsOf } from "./table-facts";

export const platformHealthFacts = {
  platformSignals: {
    retention: {
      outside:
        "current state of DiveDay's own machinery, replaced in place, so no history ages out",
    },
    export: { excluded: "scheduler machinery, not portable shop data" },
  },
} satisfies TableFactsOf<typeof tables>;
