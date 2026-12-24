import type * as tables from "../crew";
import type { TableFactsOf } from "./table-facts";

export const crewFacts = {
  staffCredentials: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
  staffCredentialHistory: {
    retention: { outside: "retained with the staff credential it is about" },
    export: "file",
  },
  tripAssignments: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
  },
  tripSeriesCrew: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  staffShifts: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
  crewAvailabilityBlocks: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
  crewAwayAcknowledgements: {
    retention: {
      outside: "current state of the departure's crew, gone when the person comes off it",
    },
    export: "file",
  },
  crewAssignmentRequests: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
  },
  crewNotices: {
    retention: "window",
    export: { excluded: "delivery plumbing; the crew list itself exports as trip_assignments" },
  },
} satisfies TableFactsOf<typeof tables>;
