import type * as tables from "../departure-desk";
import type { TableFactsOf } from "./table-facts";

export const departureDeskFacts = {
  lostItems: {
    retention: "window",
    export: "file",
    people: {
      personId: { kind: "subject", merge: "move", erase: "delete", export: "own" },
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "which crew member found the item",
      },
      resolvedByPersonId: { kind: "actor", merge: "leave", why: "who handed it back or let it go" },
    },
  },
  departureNotes: {
    retention: "window",
    export: "file",
    people: {
      sentByPersonId: { kind: "actor", merge: "leave", why: "who sent the note to the departure" },
    },
  },
  boardingObservations: {
    retention: {
      unbounded:
        "Each row is the desk seeing a diver at the dock, and what became of it (the seat taken back, or why not). It is the same evidence as a desk arrival, and a physical boarding observation is never lost. Its person references are actors, kept on erasure like the other desk trails.",
    },
    export: {
      excluded: "a dock tap waiting for its seat; the outcome is the seat and its activity line",
    },
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who saw the diver at the dock" },
      dismissedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who set aside a dock sighting that could not take its seat back",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
