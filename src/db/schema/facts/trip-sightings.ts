import type * as tables from "../trip-sightings";
import type { TableFactsOf } from "./table-facts";

export const tripSightingsFacts = {
  tripSightings: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: {
      kept: "what a crew tapped at a site: a species slug from DiveDay’s own catalog, a count, and the site’s name as it stood. Its two person columns are the crew member who tapped and the one who undid it, pointers joined at read the way the catch-up strip's desk lines are",
    },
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
