import type * as tables from "../safety-drills";
import type { TableFactsOf } from "./table-facts";

export const safetyDrillsFacts = {
  safetyDrills: {
    retention: "unbounded",
    export: "file",
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who logged the drill" },
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who deleted the drill" },
    },
  },
  safetyDrillParticipants: {
    retention: "unbounded",
    export: "file",
    people: {
      personId: {
        kind: "crew",
        merge: "leave",
        why: "a crew member who took part in a drill; the insurer's record keeps who drilled",
        erase: "keep",
        export: "withheld",
        exportWhy: "a staffer's drill attendance, a staff record, not a diving one",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
