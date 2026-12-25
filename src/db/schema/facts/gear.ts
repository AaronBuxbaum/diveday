import type * as tables from "../gear";
import type { TableFactsOf } from "./table-facts";

export const gearFacts = {
  gearItems: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: {
      kept: "the shop’s own units: a serial number, a size, a service note about the unit",
    },
    people: {
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who retired the unit" },
    },
  },
  gearServiceEvents: {
    retention: {
      unbounded:
        "Service, hydro-test and inspection history is equipment evidence; retiring a unit keeps its history, while deleting the unit cascades it. Chosen over a five-year post-retirement window (product owner).",
    },
    export: "file",
    erasure: { kept: "a technician's record of servicing a unit" },
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who serviced the unit" },
    },
  },
  gearReservations: {
    retention: { outside: "part of the departure's record; a window would leave a hole in it" },
    export: "file",
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubGearRegister",
        export: "own",
      },
      releasedByPersonId: { kind: "actor", merge: "leave", why: "who let go of the hold" },
      fillRecordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who recorded a counter tank's gas",
      },
    },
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
    erasure: "swept",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubImportedHistory",
        export: "withheld",
        exportWhy:
          "the gear-history import's source evidence; neither bundle has a file for it yet",
      },
    },
  },
  rentalFitProfiles: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    exportFiles: ["rental_fit.csv"],
    exportWithout: {
      id: "a surrogate id; a person has one row",
      fitStatedAt:
        "separates a stated fit from a row holding only a note; the import works it out again from the sizes",
    },
    erasure: "swept",
    people: {
      personId: { kind: "subject", merge: "move", singleton: true, erase: "delete", export: "own" },
      fitConfirmedBy: {
        kind: "actor",
        merge: "leave",
        why: "who confirmed the fit at the counter",
      },
      needsStaffFitBy: { kind: "actor", merge: "leave", why: "who asked for a hands-on fitting" },
    },
  },
} satisfies TableFactsOf<typeof tables>;
