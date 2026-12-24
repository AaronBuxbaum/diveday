import type * as tables from "../waivers";
import type { TableFactsOf } from "./table-facts";

export const waiversFacts = {
  waiverTemplates: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  waiverMaterialityDecisions: {
    retention: {
      outside:
        "signed evidence; no clock expires it (H-20260730-evidence-retention-period-deletion)",
    },
    export: "file",
  },
  waiverRecords: {
    retention: {
      outside:
        "signed evidence; no clock expires it (H-20260730-evidence-retention-period-deletion)",
    },
    export: "file",
  },
  waiverDrafts: {
    retention: { outside: "deleted when the release is signed, moved or erased" },
    export: { excluded: "unsubmitted draft state, never a signed record" },
  },
  waiverSealAcknowledgements: {
    retention: { outside: "speaks for the release it names, and goes the way that release goes" },
    export: "file",
  },
  waiverDeliveries: {
    retention: "window",
    export: { excluded: "per-channel delivery mechanics; the outcome is on waiver_records.csv" },
  },
} satisfies TableFactsOf<typeof tables>;
