import type * as tables from "../crew";
import type { TableFactsOf } from "./table-facts";

export const crewFacts = {
  staffCredentials: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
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
  },
  tripAssignments: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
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
