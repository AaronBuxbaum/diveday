import type * as tables from "../safety-drills";
import type { TableFactsOf } from "./table-facts";

export const safetyDrillsFacts = {
  safetyDrills: {
    retention: {
      unbounded:
        "The drill log is what an insurer renewal reads: when the shop last drilled oxygen, a missing diver, a person overboard or a fire. A window would erase the history a renewal asks for.",
    },
    export: "file",
    erasure: { kept: "a drill the shop held, for its insurer" },
    people: {
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who logged the drill" },
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who deleted the drill" },
    },
  },
  safetyDrillParticipants: {
    retention: {
      unbounded:
        "Who took part in each drill, read with the drill log at an insurer renewal. A window would erase the history a renewal asks for.",
    },
    export: "file",
    erasure: { kept: "a crew member who took part in a drill" },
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
