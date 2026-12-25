import type * as tables from "../boats";
import type { TableFactsOf } from "./table-facts";

export const boatsFacts = {
  boats: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: { outside: "the shop’s vessels" },
  },
  tripLenses: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: { outside: "the shop’s own word for a kind of day" },
  },
} satisfies TableFactsOf<typeof tables>;
