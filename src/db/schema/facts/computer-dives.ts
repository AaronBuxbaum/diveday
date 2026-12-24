import type * as tables from "../computer-dives";
import type { TableFactsOf } from "./table-facts";

export const computerDivesFacts = {
  computerImportBatches: {
    retention: {
      outside: "personal instrument history follows the person; requested erasure removes it",
    },
    export: "file",
  },
  computerDives: {
    retention: {
      outside: "personal instrument history follows the person; requested erasure removes it",
    },
    export: "file",
  },
  computerDiveProfiles: {
    retention: {
      outside: "personal instrument history follows the person; requested erasure removes it",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
