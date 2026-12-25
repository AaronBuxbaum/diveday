import type * as tables from "../core";
import type { TableFactsOf } from "./table-facts";

export const coreFacts = {
  shops: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    exportFiles: ["shop.csv"],
    exportWithout: {
      id: "names the shop every file in the bundle already belongs to",
      jurisdiction: "DiveDay-side configuration, not a shop record",
      isDemo: "DiveDay-side configuration, not a shop record",
      demoStartsDismissedAt: "demo-only banner state; a demo is never a real shop's backup",
      latitude: "DiveDay-side configuration, not a shop record",
      longitude: "DiveDay-side configuration, not a shop record",
      unitsConfirmedAt: "setup progress; a restored shop should be asked about its units again",
      setupHiddenAt: "setup progress: the owner hid the checklist",
      contactEmailConfirmedAt:
        "proof the shop controls its contact address; a restored shop confirms again",
      inboundEmailToken:
        "the inbound address's routing token, a credential in all but name; a restore mints a fresh one (ADR 20260907-two-way-inbox)",
      seatSoldAlertedThrough: "the seat-sold alert's send cursor",
      shoreAlertEmail:
        "the shore contact's address and consent; a restore asks afresh (H-20261014-stale-roll-call-recipients)",
      shoreAlertConsentAt:
        "the shore contact's address and consent; a restore asks afresh (H-20261014-stale-roll-call-recipients)",
      shoreAlertConsentByPersonId:
        "the shore contact's address and consent; a restore asks afresh (H-20261014-stale-roll-call-recipients)",
      shoreAlertConfirmedAt:
        "the shore contact's address and consent; a restore asks afresh (H-20261014-stale-roll-call-recipients)",
      bookkeeperEmail:
        "the bookkeeper's address, its confirmation and send state; a restore asks afresh",
      bookkeeperEmailSetAt:
        "the bookkeeper's address, its confirmation and send state; a restore asks afresh",
      bookkeeperEmailSetByPersonId:
        "the bookkeeper's address, its confirmation and send state; a restore asks afresh",
      bookkeeperSentMonth:
        "the bookkeeper's address, its confirmation and send state; a restore asks afresh",
      bookkeeperConfirmedAt:
        "the bookkeeper's address, its confirmation and send state; a restore asks afresh",
      bookkeeperConfirmTokenHash:
        "the bookkeeper's address, its confirmation and send state; a restore asks afresh",
      bookkeeperConfirmExpiresAt:
        "the bookkeeper's address, its confirmation and send state; a restore asks afresh",
      bookkeeperBouncedAt:
        "the bookkeeper's address, its confirmation and send state; a restore asks afresh",
      nameFlaggedAt: "DiveDay's own review of the shop's name",
      nameClearedAt: "DiveDay's own review of the shop's name",
      offlineErasureEpoch: "the offline erasure cutoff, meaningless in a restored database",
    },
    erasure: {
      outside:
        "the business: its name, its front-desk address and phone, its timezone and its own words. Erasing a diver does not touch the shop they dived with, except the shore contact's alert address (H-20261014-stale-roll-call-recipients) and the bookkeeper's month-end address with its confirmation and link (item 35), which the erasure clears when either is the diver's",
    },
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
    exportWithout: {
      locale:
        "a language inferred from the diver's own request, not a fact the shop entered; null on import falls back to the shop's locale (ADR 20260731-per-person-notification-locale)",
    },
    erasure: "swept",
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
