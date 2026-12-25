import type * as tables from "../waivers";
import type { TableFactsOf } from "./table-facts";

export const waiversFacts = {
  waiverTemplates: {
    retention: { outside: "shop configuration, kept until the shop edits or deletes it" },
    export: "file",
    erasure: {
      outside:
        "the text a shop asks people to sign, versioned. The *signatures* are `waiver_records`, which the erasure strips and re-seals",
    },
  },
  waiverMaterialityDecisions: {
    retention: {
      outside:
        "signed evidence; no clock expires it (H-20260730-evidence-retention-period-deletion)",
    },
    export: "file",
    exportWithout: {
      seq: "a database-wide tiebreak whose gaps count other shops' rows",
    },
    erasure: {
      kept: "an owner's ruling on whether a template change was material — a decision about the shop’s text, not about any signer",
    },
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
    exportWithout: {
      templateBody: "the frozen copy; waiver_templates.csv carries the text",
      deliveryStatus: "provider delivery state; a destination issues its own link and delivery",
      deliveryProviderMessageId:
        "provider delivery state; a destination issues its own link and delivery",
      deliveryProviderStatus:
        "provider delivery state; a destination issues its own link and delivery",
      deliveryProviderStatusAt:
        "provider delivery state; a destination issues its own link and delivery",
      deliveryError: "provider delivery state; a destination issues its own link and delivery",
      medicalClearanceDocumentUrl:
        "the physician's evaluation stays private: the link opens only inside DiveDay, and a bundle leaves its custody; the facts are exported",
      diverMedicalFormUrl:
        "the diver's own medical form stays private, as the physician's evaluation does",
      integrityValid: "a cached seal verdict; `integrity_hash` is exported",
      integrityCheckedAt: "when the cached seal verdict was taken",
    },
    erasure: "swept",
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
    erasure: "swept",
  },
  waiverSealAcknowledgements: {
    retention: { outside: "speaks for the release it names, and goes the way that release goes" },
    export: "file",
    exportWithout: {
      stateDigest: "keyed with this installation's seal key",
    },
    erasure: "swept",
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
    erasure: "swept",
  },
} satisfies TableFactsOf<typeof tables>;
