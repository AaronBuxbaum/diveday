import type * as tables from "../boats";
import type { TableFactsOf } from "./table-facts";

export const boatsFacts = {
  boats: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  tripLenses: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
