import type * as tables from "../erasure";
import type { TableFactsOf } from "./table-facts";

export const erasureFacts = {
  privatePersonPhotoUploads: {
    retention: {
      outside:
        "an obligation deleted when it is discharged; a window would delete exactly the rows still owed",
    },
    export: { excluded: "private provider cleanup obligations, not portable shop records" },
  },
  mediaDeletionAttempts: {
    retention: {
      outside:
        "an obligation deleted when it is discharged; a window would delete exactly the rows still owed",
    },
    export: { excluded: "internal reconciliation ledger, not a shop record" },
  },
  processorErasureObligations: {
    retention: {
      outside:
        "an obligation deleted when it is discharged; a window would delete exactly the rows still owed",
    },
    export: {
      excluded:
        "what erasure still owes at Stripe; a bundle would carry it where nobody can discharge it (ADR 20260803-processor-erasure-obligations)",
    },
  },
} satisfies TableFactsOf<typeof tables>;
