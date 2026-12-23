import type { AppDb } from "@/db/client";
import {
  createNitroxCertification,
  deleteNitroxCertification,
  reverseNitroxReview,
  reviewNitroxCertification,
  unreviewNitroxCertification,
} from "@/db/gear/nitrox";
import type { Card, CertificationAgency } from "@/db/schema";
import type { CertificationLevel } from "@/lib/boarding/readiness";
import {
  reverseCertificationReview,
  reverseSpecialtyReview,
  reviewCertification,
  reviewSpecialtyCertification,
  unreviewCertification,
  unreviewSpecialtyCertification,
} from "./card-review";
import {
  createCertification,
  createSpecialtyCertification,
  deleteCertification,
  deleteSpecialtyCertification,
} from "./certifications";
import {
  issueShopCertification,
  issueShopNitroxCertification,
  issueShopSpecialtyCertification,
} from "./shop-issued";

export type Kind = Card["kind"];
export const KINDS: readonly Kind[] = ["level", "specialty", "nitrox"];

type Target = { shopId: string; certificationId: string };
type Sighting = { agency: CertificationAgency; identifier: string; level: CertificationLevel };
type Undo = Target & { reviewedAt: Date };
type Issue = { shopId: string; personId: string; tripId: string; issuedByPersonId: string };

/** Every card verb called by kind, so the table in `card-verbs.test.ts` names no writer. */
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
    if (kind === "level") return createCertification(db, { ...input, level: "rescue" });
    if (kind === "specialty") {
      return createSpecialtyCertification(db, { ...input, specialty: "deep" });
    }
    return createNitroxCertification(db, input);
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
    const reviewed = { ...input, status: "verified" } as const;
    if (kind === "level") return reviewCertification(db, reviewed);
    if (kind === "specialty") return reviewSpecialtyCertification(db, reviewed);
    return reviewNitroxCertification(db, reviewed);
  },
  unreview(db: AppDb, kind: Kind, input: Undo) {
    if (kind === "level") return unreviewCertification(db, input);
    if (kind === "specialty") return unreviewSpecialtyCertification(db, input);
    return unreviewNitroxCertification(db, input);
  },
  reverse(db: AppDb, kind: Kind, input: Undo & { reversingAgencyCheck?: boolean }) {
    if (kind === "level") return reverseCertificationReview(db, input);
    if (kind === "specialty") return reverseSpecialtyReview(db, input);
    return reverseNitroxReview(db, input);
  },
  remove(db: AppDb, kind: Kind, input: Target & { deletedByPersonId: string }) {
    if (kind === "level") return deleteCertification(db, input);
    if (kind === "specialty") return deleteSpecialtyCertification(db, input);
    return deleteNitroxCertification(db, input);
  },
  issue(db: AppDb, kind: Kind, input: Issue) {
    if (kind === "level") return issueShopCertification(db, { ...input, level: "rescue" });
    if (kind === "specialty") {
      return issueShopSpecialtyCertification(db, { ...input, specialty: "deep" });
    }
    return issueShopNitroxCertification(db, input);
  },
};
