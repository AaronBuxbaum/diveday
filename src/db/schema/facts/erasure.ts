import type * as tables from "../erasure";
import type { TableFactsOf } from "./table-facts";

export const erasureFacts = {
  privatePersonPhotoUploads: {
    retention: {
      outside:
        "an obligation deleted when it is discharged; a window would delete exactly the rows still owed",
    },
    export: { excluded: "private provider cleanup obligations, not portable shop records" },
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "keep",
        eraseWhy:
          "opaque object cleanup obligations outlive erasure and retain only the anonymized subject pointer",
        export: "withheld",
        exportWhy: "internal object cleanup bookkeeping is not portable diver data",
      },
    },
  },
  mediaDeletionAttempts: {
    retention: {
      outside:
        "an obligation deleted when it is discharged; a window would delete exactly the rows still owed",
    },
    export: { excluded: "internal reconciliation ledger, not a shop record" },
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "keep",
        eraseWhy:
          "retained media versions become permanent purge obligations during erasure; identity is only the anonymized person pointer",
        export: "withheld",
        exportWhy: "internal storage deletion obligations, not portable diver data",
      },
    },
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
    erasure: {
      kept: "kept deliberately by ADR 20260803-processor-erasure-obligations: it names the erased person and whoever discharged the obligation, which is how an unfinished erasure stays visible",
    },
    people: {
      personId: {
        kind: "subject",
        merge: "leave",
        why: "provenance for an erasure, and anonymized rows never merge",
        erase: "keep",
        eraseWhy:
          "the ledger that keeps an unfinished erasure visible (ADR 20260803-processor-erasure-obligations)",
        export: "withheld",
        exportWhy:
          "what an erasure still owes at Stripe: the shop's compliance state, pointers into one Stripe account",
      },
      dischargedByPersonId: { kind: "actor", merge: "leave", why: "who discharged the obligation" },
    },
  },
} satisfies TableFactsOf<typeof tables>;
