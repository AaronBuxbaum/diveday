import type * as tables from "../course-forms";
import type { TableFactsOf } from "./table-facts";

export const courseFormsFacts = {
  courseForms: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  courseFormVersions: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  courseFormRequirements: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  courseFormRecords: {
    retention: {
      outside:
        "signed evidence; no clock expires it (H-20260730-evidence-retention-period-deletion)",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
