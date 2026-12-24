import type * as tables from "../core";
import type { TableFactsOf } from "./table-facts";

export const coreFacts = {
  shops: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    people: {
      shoreAlertConsentByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who recorded the shore contact's consent (H-20261014-stale-roll-call-recipients)",
      },
      bookkeeperEmailSetByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who set the bookkeeper's address (item 35)",
      },
    },
  },
  peopleWithRemoved: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    people: {
      anonymizedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "provenance for an erasure, and anonymized rows never merge",
      },
      mergedByPersonId: { kind: "actor", merge: "leave", why: "who ran a merge" },
      mergedIntoPersonId: {
        kind: "subject",
        merge: "leave",
        why: "the merge pointer itself — structural, and what makes the shell resolve",
        erase: "scrub",
        eraseIn: "scrubPersonRecord",
        eraseBy: "id",
        export: "withheld",
        exportWhy:
          "a record merged away; its history moved to the survivor, whose bundle carries it",
      },
      noCertificationClearedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who cleared the no-card stamp",
      },
      drysuitExperienceSeenByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who saw the diver dive dry (#2136)",
      },
      adultAttestedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who said the diver is 18 or older (H-20261007-held-seat-split-into)",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
