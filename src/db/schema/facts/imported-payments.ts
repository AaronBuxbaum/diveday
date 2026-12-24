import type * as tables from "../imported-payments";
import type { TableFactsOf } from "./table-facts";

export const importedPaymentsFacts = {
  importedPaymentHistory: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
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
