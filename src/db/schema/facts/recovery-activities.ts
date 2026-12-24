import type * as tables from "../recovery-activities";
import type { TableFactsOf } from "./table-facts";

export const recoveryActivitiesFacts = {
  recoveryActivities: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
    people: {
      createdByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "classroom recovery staff attribution resolves against the live anonymizable person",
      },
      arrangementsConfirmedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "classroom recovery staff attribution resolves against the live anonymizable person",
      },
      coordinatorPersonId: {
        kind: "crew",
        merge: "leave",
        why: "classroom coordinator attribution stays with the staff record; merge assessment explicitly refuses either assigned coordinator",
        erase: "keep",
        export: "withheld",
        exportWhy: "an activity assignment, not the coordinator’s customer record",
      },
    },
  },
  recoveryActivityOffers: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
    people: {
      actorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "classroom recovery staff attribution resolves against the live anonymizable person",
      },
    },
  },
  recoveryActivityParticipants: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
    people: {
      confirmedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "classroom recovery staff attribution resolves against the live anonymizable person",
      },
      personId: {
        kind: "subject",
        merge: "move",
        erase: "keep",
        eraseWhy:
          "id-only allocation evidence resolves to the anonymized subject; erased people cannot receive new confirmations; existing promised places remain held until explicit staff cancellation",
        export: "own",
      },
    },
  },
  recoveryActivityEvents: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
    people: {
      actorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "classroom recovery staff attribution resolves against the live anonymizable person",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
