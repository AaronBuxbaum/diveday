import type * as tables from "../course-elearning-codes";
import type { TableFactsOf } from "./table-facts";

export const courseElearningCodesFacts = {
  courseElearningCodes: {
    retention: {
      outside:
        "the shop's ledger of codes it bought follows the course; erasure releases nothing it holds",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
