import type * as tables from "../weekly-digest";
import type { TableFactsOf } from "./table-facts";

export const weeklyDigestFacts = {
  weeklyDigestSends: {
    retention: "window",
    export: { excluded: "the Monday email's send claims: delivery plumbing" },
    erasure: {
      kept: "that a staff member's Monday email went out for a week — a date and a delivery status. Only staff receive it, and it holds a date and a status, no words",
    },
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
