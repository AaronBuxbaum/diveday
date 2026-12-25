import type * as tables from "../recovery-activities";
import type { TableFactsOf } from "./table-facts";

export const recoveryActivitiesFacts = {
  recoveryActivities: {
    retention: { outside: "stays with its cancellation record, like the follow-up on it" },
    export: "file",
    erasure: {
      kept: "non-diving activity arrangements; staff names resolve live to anonymized people",
    },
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
    erasure: {
      kept: "immutable nonpersonal prepared facts and source IDs; no contact payload or recipient name",
    },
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
    erasure: {
      kept: "id-only allocation evidence; anonymized subjects cannot be newly confirmed; promised places remain held until explicit cancellation",
    },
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
    exportWithout: {
      requestHash: "retry machinery, not evidence of the activity",
      resultRevision: "retry machinery, not evidence of the activity",
    },
    erasure: { kept: "immutable id-only transitions and staff attribution; names resolve live" },
    people: {
      actorPersonId: {
        kind: "actor",
        merge: "leave",
        why: "classroom recovery staff attribution resolves against the live anonymizable person",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
