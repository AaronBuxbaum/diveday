import type * as tables from "../conservation";
import type { TableFactsOf } from "./table-facts";

export const conservationFacts = {
  tripConservation: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    people: {
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staff member recorded the departure conservation action",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
