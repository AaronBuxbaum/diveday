import type * as tables from "../weekly-digest";
import type { TableFactsOf } from "./table-facts";

export const weeklyDigestFacts = {
  weeklyDigestSends: {
    retention: "window",
    export: { excluded: "the Monday email's send claims: delivery plumbing" },
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "keep",
        export: "withheld",
        exportWhy: "that the Monday staff email went out; delivery plumbing, not a record",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
