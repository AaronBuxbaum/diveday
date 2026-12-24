import type * as tables from "../capabilities";
import type { TableFactsOf } from "./table-facts";

export const capabilitiesFacts = {
  capabilities: {
    retention: "window",
    export: { excluded: "a bearer credential, never exported" },
  },
} satisfies TableFactsOf<typeof tables>;
