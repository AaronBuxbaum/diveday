import type * as tables from "../waivers";
import type { TableFactsOf } from "./table-facts";

export const waiversFacts = {
  waiverTemplates: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
  },
  waiverMaterialityDecisions: {
    retention: {
      outside:
        "signed evidence; no clock expires it (H-20260730-evidence-retention-period-deletion)",
    },
    export: "file",
    people: {
      actorPersonId: { kind: "actor", merge: "leave", why: "who judged the answer material" },
    },
  },
  waiverRecords: {
    retention: {
      outside:
        "signed evidence; no clock expires it (H-20260730-evidence-retention-period-deletion)",
    },
    export: "file",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubWaiverRecords",
        export: "own",
      },
      anonymizedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "provenance for an erasure on a signed release",
      },
      medicalClearanceDeclinedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who declined the clearance; the accountable staffer as recorded, so never repointed",
      },
      guardianEmailErasedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who erased the guardian's address; inside its seal",
      },
      medicalClearedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who cleared the medical answer; the accountable staffer as recorded, so never repointed",
      },
      movedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who refiled the release with its split seat",
      },
      movedFromPersonId: {
        kind: "actor",
        merge: "leave",
        why: "where a refiled release sat before; inside its seal",
      },
      recordedByPersonId: { kind: "actor", merge: "leave", why: "who witnessed the signature" },
    },
  },
  waiverDrafts: {
    retention: { outside: "deleted when the release is signed, moved or erased" },
    export: { excluded: "unsubmitted draft state, never a signed record" },
  },
  waiverSealAcknowledgements: {
    retention: { outside: "speaks for the release it names, and goes the way that release goes" },
    export: "file",
    people: {
      acknowledgedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who looked into a broken waiver seal (#3891)",
      },
    },
  },
  waiverDeliveries: {
    retention: "window",
    export: { excluded: "per-channel delivery mechanics; the outcome is on waiver_records.csv" },
  },
} satisfies TableFactsOf<typeof tables>;
