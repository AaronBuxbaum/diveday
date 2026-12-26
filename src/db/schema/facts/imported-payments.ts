import type * as tables from "../imported-payments";
import type { TableFactsOf } from "./table-facts";

export const importedPaymentsFacts = {
  importedPaymentHistory: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    exportWithout: {
      dedupeKey: "re-import machinery, not a source fact",
      createdAt: "when the import ran, which `imported_at` carries",
    },
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubImportedHistory",
        export: "own",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
