import type * as tables from "../work-order-follow-up";
import type { TableFactsOf } from "./table-facts";

export const workOrderFollowUpFacts = {
  customerGearNotices: {
    retention: {
      outside:
        "read with the ticket or piece it is about; aging out a reminder would re-arm it (ADR 20261008-work-order-follow-up)",
    },
    export: {
      excluded:
        "delivery plumbing; the ticket and the piece export in their own files (ADR 20261008-work-order-follow-up)",
    },
  },
  workOrderBills: {
    retention: {
      outside:
        "read with the ticket it bills, which the shop keeps (ADR 20261008-work-order-follow-up)",
    },
    export: "file",
  },
  customerGearReminderSettings: {
    retention: {
      outside:
        "read with the ticket or piece it is about; aging out a reminder would re-arm it (ADR 20261008-work-order-follow-up)",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
