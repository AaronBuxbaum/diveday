import type * as tables from "../wallet-passes";
import type { TableFactsOf } from "./table-facts";

export const walletPassesFacts = {
  walletPasses: {
    retention: {
      outside:
        "booking snapshots are voided and soft-deleted on erasure, with no independent age prune",
    },
    export: {
      excluded: "provider object ids and pass-authentication hashes are infrastructure credentials",
    },
    erasure: "swept",
  },
  walletPassRegistrations: {
    retention: "window",
    export: { excluded: "device delivery credentials cannot be transferred to another issuer" },
    erasure: "swept",
  },
} satisfies TableFactsOf<typeof tables>;
