import type * as tables from "../trip-help-requests";
import type { TableFactsOf } from "./table-facts";

export const tripHelpRequestsFacts = {
  tripHelpRequests: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: {
      kept: "that someone at a seat asked for help and when it was handled; a kind and a status, no words. The helper and recorder are staff pointers joined at read, so an erased person resolves to the anonymized name",
    },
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
