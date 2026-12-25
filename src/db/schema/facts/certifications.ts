import type * as tables from "../certifications";
import type { TableFactsOf } from "./table-facts";

export const certificationsFacts = {
  cards: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubCertificationEvidence",
        export: "own",
      },
      juniorStatusVerifiedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "the staff member who sighted the card",
      },
      agencyCheckVerdictByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "the staff member whose browser ran the last agency check",
      },
      deletedByPersonId: { kind: "actor", merge: "leave", why: "who removed the card" },
      issuedByPersonId: { kind: "actor", merge: "leave", why: "who entered the card" },
      processedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "who told the agency about the card",
      },
      reviewedByPersonId: { kind: "actor", merge: "leave", why: "who confirmed the card" },
    },
  },
  certificationJuniorReviews: {
    retention: {
      unbounded:
        "Corrections stay with the card; requested erasure removes the person's evidence, and deleting the card cascades it.",
    },
    export: "file",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "delete",
        eraseIn: "scrubCertificationEvidence",
        export: "own",
      },
      recordedByPersonId: {
        kind: "actor",
        merge: "leave",
        why: "the staff member who sighted the card",
      },
    },
  },
  priorVisits: {
    retention: {
      outside:
        "what a shop knows about a person, kept until requested erasure, never a dormancy timer",
    },
    export: "file",
    people: {
      personId: {
        kind: "subject",
        merge: "move",
        erase: "scrub",
        eraseIn: "scrubImportedHistory",
        export: "own",
      },
    },
  },
} satisfies TableFactsOf<typeof tables>;
