import type * as tables from "../trip-sightings";
import type { TableFactsOf } from "./table-facts";

export const tripSightingsFacts = {
  tripSightings: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    people: {
      deletedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who took the mis-tapped sighting back",
      },
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which crew member tapped the chip",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
