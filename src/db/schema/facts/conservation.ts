import type * as tables from "../conservation";
import type { TableFactsOf } from "./table-facts";

export const conservationFacts = {
  tripConservation: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: {
      kept: "measured actions from a departure: kind, quantity, place and staff prose, attributed to the shop. Its only person key names the staff recorder; a mention of an erased diver in staff prose stays (owner, 2026-11-01)",
    },
    people: {
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staff member recorded the departure conservation action",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
