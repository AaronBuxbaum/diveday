import type * as tables from "../computer-dives";
import type { TableFactsOf } from "./table-facts";

export const computerDivesFacts = {
  computerDiveProfiles: {
    retention: {
      outside: "personal instrument history follows the person; requested erasure removes it",
    },
    export: "file",
    erasure: "swept",
    people: {
      personId: { kind: "subject", merge: "move", erase: "delete", export: "own" },
    },
  },
  computerDives: {
    retention: {
      outside: "personal instrument history follows the person; requested erasure removes it",
    },
    export: "file",
    erasure: "swept",
    people: {
      personId: { kind: "subject", merge: "move", erase: "delete", export: "own" },
    },
  },
  computerImportBatches: {
    retention: {
      outside: "personal instrument history follows the person; requested erasure removes it",
    },
    export: "file",
    erasure: "swept",
    people: {
      personId: { kind: "subject", merge: "move", erase: "delete", export: "own" },
    },
  },
} satisfies TableFactsOf<typeof tables>;
