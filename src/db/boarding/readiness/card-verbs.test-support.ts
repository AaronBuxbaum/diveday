import type { AppDb } from "@/db/client";
import type { Card, CertificationAgency } from "@/db/schema";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import { deleteCard } from "./card-delete";
import { reverseCardReview, reviewCard, unreviewCard } from "./card-review";
import { type CardSubject, createCard } from "./certifications";
import { issueShopCard } from "./shop-issued";

export type Kind = Card["kind"];
export const KINDS: readonly Kind[] = ["level", "specialty", "nitrox"];

type Target = { shopId: string; certificationId: string };
type Sighting = { agency: CertificationAgency; identifier: string; level: CertificationLevel };
type Undo = Target & { reviewedAt: Date };
type Issue = { shopId: string; personId: string; tripId: string; issuedByPersonId: string };

const SUBJECTS: { readonly [K in Kind]: CardSubject & { kind: K } } = {
  level: { kind: "level", level: "rescue" },
  specialty: { kind: "specialty", specialty: "deep" },
  nitrox: { kind: "nitrox" },
};

/** Every card verb called by kind, so the table in `card-review.verbs.test.ts` names no writer. */
export const cardVerbs = {
  create(
    db: AppDb,
    kind: Kind,
    input: {
      shopId: string;
      personId: string;
      agency: CertificationAgency;
      identifier: string;
      selfDeclaredAt?: Date;
    },
  ) {
    return createCard(db, { ...input, ...SUBJECTS[kind] });
  },
  review(
    db: AppDb,
    kind: Kind,
    input: Target & {
      reviewedByPersonId: string;
      reviewNote?: string;
      sighting?: Sighting;
      agencyChecked?: boolean;
      matchedClaim?: {
        agency: CertificationAgency;
        level: CertificationLevel;
        number: string | null;
      };
    },
  ) {
    return reviewCard(db, { ...input, kind, status: "verified" });
  },
  unreview(db: AppDb, kind: Kind, input: Undo) {
    return unreviewCard(db, { ...input, kind });
  },
  reverse(db: AppDb, kind: Kind, input: Undo & { reversingAgencyCheck?: boolean }) {
    return reverseCardReview(db, { ...input, kind });
  },
  remove(db: AppDb, kind: Kind, input: Target & { deletedByPersonId: string }) {
    return deleteCard(db, { ...input, kind });
  },
  issue(db: AppDb, kind: Kind, input: Issue) {
    return issueShopCard(db, { ...input, ...SUBJECTS[kind] });
  },
};
