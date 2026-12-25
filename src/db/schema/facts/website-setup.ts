import type * as tables from "../website-setup";
import type { TableFactsOf } from "./table-facts";

export const websiteSetupFacts = {
  websiteSetupDrafts: {
    retention: "window",
    export: {
      excluded:
        "a working draft read off the shop's website; what it accepts is exported where it lands",
    },
    erasure: {
      outside:
        "lines Claude read off the shop’s own public website for the owner to accept: shop facts, prices and policies, never a diver",
    },
  },
} satisfies TableFactsOf<typeof tables>;
