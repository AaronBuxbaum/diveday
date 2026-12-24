import type * as tables from "../certifications";
import type { TableFactsOf } from "./table-facts";

export const certificationsFacts = {
  cards: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
  certificationJuniorReviews: { retention: "unbounded", export: "file" },
  priorVisits: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
