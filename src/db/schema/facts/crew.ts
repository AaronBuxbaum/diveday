import type * as tables from "../crew";
import type { TableFactsOf } from "./table-facts";

export const crewFacts = {
  staffCredentials: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    erasure: "swept",
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "scrub",
        eraseIn: "scrubPersonRecord",
        export: "own",
      },
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who removed the credential" },
      reviewedByPersonId: { kind: "actor", merge: "leave", why: "who confirmed the credential" },
    },
  },
  staffCredentialHistory: {
    retention: { outside: "retained with the staff credential it is about" },
    export: "file",
    exportWithout: {
      seq: "a database-wide tiebreak whose gaps count other shops' rows",
    },
    erasure: "swept",
  },
  tripAssignments: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    exportWithout: {
      offlineIncarnation:
        "this database's own authority over offline marks, meaningless in a restored one",
    },
    erasure: "swept",
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        withoutShop: true,
        erase: "scrub",
        eraseIn: "scrubTrainingPlans",
        export: "withheld",
        exportWhy:
          "a staffer's own staff record, not a diving one; whether a staff request for it gets a file is a human decision",
      },
      trainingPlanByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "planning records involving a merged person are cleared",
        erase: "null",
        eraseIn: "scrubTrainingPlans",
      },
      trainingPlanInstructorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "planning records involving a merged person are cleared",
        erase: "null",
        eraseIn: "scrubTrainingPlans",
      },
      assignedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which staffer rostered the crew member",
      },
    },
  },
  tripSeriesCrew: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: {
      kept: "who sails with a repeating departure on every new date — a staff roster row, like `trip_assignments`",
    },
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "keep",
        export: "withheld",
        exportWhy:
          "a staffer's own staff record, not a diving one; whether a staff request for it gets a file is a human decision",
      },
    },
  },
  staffShifts: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    erasure: "swept",
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "scrub",
        eraseIn: "scrubPersonRecord",
        export: "withheld",
        exportWhy:
          "a staffer's own staff record, not a diving one; whether a staff request for it gets a file is a human decision",
      },
      createdByPersonId: { kind: "actor", merge: "leave", why: "who wrote the shift" },
    },
  },
  crewAvailabilityBlocks: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    exportWithout: {
      deletedAt: "a deleted row stays out of the file, so it would be blank on every row",
    },
    erasure: "swept",
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "scrub",
        eraseIn: "scrubPersonRecord",
        export: "withheld",
        exportWhy:
          "a staffer's own staff record, not a diving one; whether a staff request for it gets a file is a human decision",
      },
      decidedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who approved or declined the days off",
      },
      createdByPersonId: { kind: "actor", merge: "leave", why: "who blocked the days" },
    },
  },
  crewAwayAcknowledgements: {
    retention: {
      outside: "current state of the departure's crew, gone when the person comes off it",
    },
    export: "file",
    erasure: {
      kept: "that a staffer said an away crew member is working a departure anyway, and who took it back — four ids and two dates. Only crew are its subject, and it holds ids and dates, no words",
    },
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "keep",
        export: "withheld",
        exportWhy:
          "a staffer's own staff record, not a diving one; whether a staff request for it gets a file is a human decision",
      },
      acknowledgedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who said the crew member is working it anyway",
      },
      clearedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who said they are no longer working it",
      },
    },
  },
  crewAssignmentRequests: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    exportWithout: {
      deletedAt: "a deleted row stays out of the file, so it would be blank on every row",
    },
    erasure: { kept: "a crew member asking for a departure, and the answer" },
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "keep",
        export: "withheld",
        exportWhy:
          "a staffer's own staff record, not a diving one; whether a staff request for it gets a file is a human decision",
      },
      decidedByPersonId: { kind: "actor", merge: "leave", why: "who answered the ask" },
    },
  },
  crewNotices: {
    retention: "window",
    export: { excluded: "delivery plumbing; the crew list itself exports as trip_assignments" },
    erasure: {
      kept: "that a crew member was put on, taken off, or answered about a departure — a change code, two ids and two dates. Only crew are its subject, and it holds ids and dates, no words",
    },
    // Only crew are the subject of crew news (ADR 20261009-crew-hear-about-their-boats).
    people: {
      personId: {
        kind: "crew",
        merge: "refuse",
        erase: "keep",
        export: "withheld",
        exportWhy: "crew news waiting to be told; delivery plumbing, not a record",
      },
      actorPersonId: { kind: "actor", merge: "leave", why: "who made the crew change" },
    },
  },
} satisfies TableFactsOf<typeof tables>;
