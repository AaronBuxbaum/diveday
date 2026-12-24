import type * as tables from "../courses";
import type { TableFactsOf } from "./table-facts";

export const coursesFacts = {
  courses: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  courseSessionProgress: {
    retention: {
      outside: "a student's ticked sessions follow the person; requested erasure removes them",
    },
    export: "file",
    people: {
      personId: { kind: "subject", merge: "move", erase: "delete", export: "own" },
      doneByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer ticked the session done",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
