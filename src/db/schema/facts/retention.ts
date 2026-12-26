import type * as tables from "../retention";
import type { TableFactsOf } from "./table-facts";

export const retentionFacts = {
  retentionPruneState: {
    retention: { outside: "one mutable scheduler cursor, never an age-pruned trail" },
    export: { excluded: "scheduler machinery, not portable shop data" },
    erasure: {
      outside: "global scheduler machinery containing only a table code, no personal data",
    },
  },
} satisfies TableFactsOf<typeof tables>;
