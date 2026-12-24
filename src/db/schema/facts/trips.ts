import type * as tables from "../trips";
import type { TableFactsOf } from "./table-facts";

export const tripsFacts = {
  tripSeries: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  tripSeriesSkips: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  tripsWithDeleted: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    people: {
      courseTeachingNoteByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "instructor attribution on a departure, not a diver record",
        export: "withheld",
      },
    },
  },
  tripScheduleDays: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  tripDives: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  executedDives: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    people: {
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who deleted the logged dive" },
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who logged the dive" },
    },
  },
  tripRequirements: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
