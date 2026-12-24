import type * as tables from "../website-setup";
import type { TableFactsOf } from "./table-facts";

export const websiteSetupFacts = {
  websiteSetupDrafts: {
    retention: "window",
    export: {
      excluded:
        "a working draft read off the shop's website; what it accepts is exported where it lands",
    },
  },
} satisfies TableFactsOf<typeof tables>;
