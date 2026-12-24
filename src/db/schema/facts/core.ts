import type * as tables from "../core";
import type { TableFactsOf } from "./table-facts";

export const coreFacts = {
  shops: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  peopleWithRemoved: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
