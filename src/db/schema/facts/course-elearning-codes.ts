import type * as tables from "../course-elearning-codes";
import type { TableFactsOf } from "./table-facts";

export const courseElearningCodesFacts = {
  courseElearningCodes: {
    retention: {
      outside:
        "the shop's ledger of codes it bought follows the course; erasure releases nothing it holds",
    },
    export: "file",
    erasure: {
      kept: "the shop's own ledger of codes it bought, kept as spent when the student holding one is erased",
    },
    people: {
      assignedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer handed the code to a student",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
