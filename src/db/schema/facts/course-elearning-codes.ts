import type * as tables from "../course-elearning-codes";
import type { TableFactsOf } from "./table-facts";

export const courseElearningCodesFacts = {
  courseElearningCodes: {
    retention: {
      outside:
        "the shop's ledger of codes it bought follows the course; erasure releases nothing it holds",
    },
    export: "file",
    people: {
      assignedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer handed the code to a student",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
