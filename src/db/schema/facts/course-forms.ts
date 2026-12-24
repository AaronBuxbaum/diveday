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
    people: {
      createdByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who wrote that version of the form",
      },
    },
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
    // Move via `refileCourseFormRecords`, re-sealing only verified records (ADR 20261008-course-forms).
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubCourseFormRecords",
        export: "own",
      },
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who recorded the paper form" },
      anonymizedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who erased the signer's names from the form",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
