import type * as tables from "../trip-help-requests";
import type { TableFactsOf } from "./table-facts";

export const tripHelpRequestsFacts = {
  tripHelpRequests: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    people: {
      helperPersonId: {
        kind: "crew",
        merge: "leave",
        why: "which crew member the desk confirmed would help; staff assignment attribution stays with that person",
        erase: "keep",
        export: "withheld",
        exportWhy:
          "the crew member who said they would help; the ask is about a departure, not about them",
      },
      resolvedByPersonId: { kind: "actor", merge: "leave", why: "who answered the ask" },
    },
  },
} satisfies TableFactsOf<typeof tables>;
