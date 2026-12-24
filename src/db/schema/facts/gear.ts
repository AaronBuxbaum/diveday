import type * as tables from "../gear";
import type { TableFactsOf } from "./table-facts";

export const gearFacts = {
  gearItems: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  gearServiceEvents: { retention: "unbounded", export: "file" },
  gearReservations: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  priorGearAssignments: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: {
      excluded:
        "source evidence attached to the gear-history import, not a live reservation or booking record",
    },
  },
  rentalFitProfiles: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
} satisfies TableFactsOf<typeof tables>;
