import type * as tables from "../weekly-digest";
import type { TableFactsOf } from "./table-facts";

export const weeklyDigestFacts = {
  weeklyDigestSends: {
    retention: "window",
    export: { excluded: "the Monday email's send claims: delivery plumbing" },
  },
} satisfies TableFactsOf<typeof tables>;
