import type * as tables from "../capabilities";
import type { TableFactsOf } from "./table-facts";

export const capabilitiesFacts = {
  capabilities: {
    retention: "window",
    export: { excluded: "a bearer credential, never exported" },
    erasure: "swept",
    // Merge follows `CAPABILITY_POLICY`; diver sign-in links and sessions stay behind and are erased (ADR 20261125-diver-sign-in).
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "delete",
        eraseIn: "scrubPersonOnlyRows",
        export: "withheld",
        exportWhy: "a bearer credential; carrying it out would hand on what it grants",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
