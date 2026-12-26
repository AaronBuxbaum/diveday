import type * as tables from "../course-forms";
import type { TableFactsOf } from "./table-facts";

export const courseFormsFacts = {
  courseForms: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: { outside: "the course forms a shop asks students to sign, by title and agency code" },
  },
  courseFormVersions: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: {
      kept: "the wording of a course form as the shop saved it, and the staffer who saved it. The signed copy is `course_form_records`, which the erasure redacts",
    },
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
    erasure: { outside: "which course asks for which form, and from when" },
  },
  courseFormRecords: {
    retention: {
      outside:
        "signed evidence; no clock expires it (H-20260730-evidence-retention-period-deletion)",
    },
    export: "file",
    erasure: "swept",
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
