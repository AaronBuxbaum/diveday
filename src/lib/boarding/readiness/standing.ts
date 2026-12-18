import type {
  Certification,
  DiveSpecialty,
  NitroxCertification,
  SpecialtyCertification,
} from "@/db/schema";
import type { ReadinessBlockerCode } from "@/lib/boarding/readiness-blocker-codes";
import {
  type CertificationLevel,
  certificationRank,
} from "@/lib/certifications/certification-levels";
import { nowDate } from "@/lib/time/clock";
import type { Requirement } from "@/lib/waivers/requirement";
import type { CertificationInTraining, ReadinessBlocker } from "./blockers";
import {
  hasVerifiedCertificationAtLeast,
  isUnsightedSelfDeclaration,
  validVerifiedCertification,
} from "./cards";

/** Blocker codes an ended course's card would clear. Not a self-declared card: verifying it is the fix. */
const ENDED_COURSE_CODES: ReadonlySet<ReadinessBlockerCode> = new Set([
  "certification_missing",
  "certification_insufficient",
  "certification_not_yet",
]);

/** Names the latest ended course certifying the blocker's level; the blocker stands, this says where the fix is. */
function withEndedCourse(
  blocker: ReadinessBlocker,
  minimumLevel: CertificationLevel,
  coursesEnded: readonly (CertificationInTraining & { tripId: string })[] | undefined,
): ReadinessBlocker {
  if (!ENDED_COURSE_CODES.has(blocker.code)) return blocker;
  const ended = (coursesEnded ?? [])
    .filter((course) => certificationRank(course.level) >= certificationRank(minimumLevel))
    .reduce<(CertificationInTraining & { tripId: string }) | null>(
      (latest, course) =>
        // mutation-ok: two courses ending at the same instant are equally the one that ended last, so which is named is arbitrary
        !latest || course.finishesAt.getTime() > latest.finishesAt.getTime() ? course : latest,
      null,
    );
  return ended
    ? { ...blocker, params: { ...blocker.params, endedCourseTripId: ended.tripId } }
    : blocker;
}

function certificationBlocker(
  certifications: readonly Certification[],
  minimumLevel: CertificationLevel,
  inTraining: readonly CertificationInTraining[],
  noCertificationDeclared: boolean,
  now: Date,
): ReadinessBlocker | null {
  const verified = certifications.filter(validVerifiedCertification);
  if (hasVerifiedCertificationAtLeast(certifications, minimumLevel)) {
    return null;
  }
  // `pending` with a card number means the shop holds something to look up. A numberless
  // self-declaration holds nothing, so it gets its own code below and keeps the card-entry form
  // (`CERT_ENTRY_CODES`). A typed-in card is stamped `selfDeclaredAt` and carries a number: it belongs here.
  const heldForReview = (certification: Certification) =>
    !isUnsightedSelfDeclaration(certification) || Boolean(certification.identifier);
  if (
    certifications.some(
      (certification) =>
        certification.status === "pending" &&
        heldForReview(certification) &&
        certificationRank(certification.level) >= certificationRank(minimumLevel),
    )
  ) {
    return { code: "certification_pending" };
  }
  // Booked on a course that gets them there: below a card at the level, above every "not certified".
  // Only a course still ahead counts.
  if (
    inTraining.some(
      (course) =>
        course.finishesAt.getTime() > now.getTime() &&
        certificationRank(course.level) >= certificationRank(minimumLevel),
    )
  ) {
    return { code: "certification_in_training", params: { requiredLevel: minimumLevel } };
  }
  if (verified.length > 0) {
    const heldLevel = verified
      .map((certification) => certification.level)
      // mutation-ok: a tie in rank is the same level, so > and >= give the same level
      .reduce((best, level) => (certificationRank(level) > certificationRank(best) ? level : best));
    return {
      code: "certification_insufficient",
      params: { requiredLevel: minimumLevel, heldLevel },
    };
  }
  // A submitted number below the requirement: blocked, distinct from verified and from no record.
  const submitted = certifications.filter(
    (card) => card.status === "pending" && Boolean(card.identifier),
  );
  if (submitted.length > 0) {
    const heldLevel = submitted
      .map((card) => card.level)
      // mutation-ok: a tie in rank is the same level, so > and >= give the same level
      .reduce((best, level) => (certificationRank(level) > certificationRank(best) ? level : best));
    return {
      code: "certification_insufficient",
      params: { requiredLevel: minimumLevel, heldLevel, heldUnverified: true },
    };
  }
  // The diver's own "not yet": below anything the shop holds, above a bare declared level and `missing`.
  if (noCertificationDeclared) {
    return { code: "certification_not_yet", params: { requiredLevel: minimumLevel } };
  }
  // A declared level with no number: nothing to look up. It can wait for check-in.
  if (
    certifications.some(
      (certification) => isUnsightedSelfDeclaration(certification) && !certification.identifier,
    )
  ) {
    return { code: "certification_self_declared" };
  }
  return { code: "certification_missing" };
}

/** Whether a card clears this specialty's gate; also asked by the drysuit advisory (`src/lib/safety/drysuit-card.ts`). */
export function holdsSpecialtyCard(
  specialtyCertifications: readonly SpecialtyCertification[],
  specialty: DiveSpecialty,
): boolean {
  return specialtyCertifications.some(
    (card) =>
      card.specialty === specialty &&
      card.status === "verified" &&
      // Confirmed by a staffer, or never needed confirming (entered by hand).
      (!card.importedAt || card.reviewedAt),
  );
}

/**
 * A specialty clears only on a verified, unexpired card of that specialty. An imported card also
 * needs the staff confirm (`reviewedAt`), stricter than the level ladder (ADR 20260725-import-specialty-cards).
 */
function specialtyBlocker(
  specialtyCertifications: readonly SpecialtyCertification[],
  specialty: DiveSpecialty,
): ReadinessBlocker | null {
  if (holdsSpecialtyCard(specialtyCertifications, specialty)) return null;
  const cards = specialtyCertifications.filter((card) => card.specialty === specialty);
  // Ahead of `pending`/`missing`: one staff tap from cleared. The gate stays shut either way.
  if (cards.some((card) => card.status === "verified" && card.importedAt && !card.reviewedAt)) {
    return { code: "specialty_import_unconfirmed", params: { specialty } };
  }
  if (cards.some((card) => card.status === "pending")) {
    return { code: "specialty_pending", params: { specialty } };
  }
  return { code: "specialty_missing", params: { specialty } };
}

/** Nitrox clears only on a verified enriched-air card; those carry no expiry. */
function nitroxBlocker(
  nitroxCertifications: readonly NitroxCertification[],
): ReadinessBlocker | null {
  if (nitroxCertifications.some((card) => card.status === "verified")) return null;
  // A bare public opt-in tick is not a card in a staffer's hand.
  if (
    nitroxCertifications.some(
      (card) => card.status === "pending" && !isUnsightedSelfDeclaration(card),
    )
  ) {
    return { code: "nitrox_pending" };
  }
  if (nitroxCertifications.some(isUnsightedSelfDeclaration)) {
    return { code: "nitrox_self_declared" };
  }
  return { code: "nitrox_missing" };
}

/**
 * The evidence ladder: readiness and admission read the same rows, differing only in threshold.
 * `verified` (boarding): verified, unexpired, specialty confirmed. `sale` (`decideTripAdmission`): any
 * row, the typed rung, or a course first; only a settled impossibility blocks. Everything `verified`
 * clears also clears at `sale`, so admission is never stricter. Blockers: level, specialties, nitrox.
 */
type StandingThreshold = "verified" | "sale";

/** What a departure asks of the diver in the water; a `Requirement` fits. */
type StandingDemand = Pick<
  Requirement,
  "minimumCertificationLevel" | "requiredSpecialties" | "requiresNitrox"
>;

/** The rows a standing reads; each threshold ignores fields it does not read. */
export type StandingEvidence = {
  certifications: readonly Certification[];
  specialtyCertifications: readonly SpecialtyCertification[];
  nitroxCertifications: readonly NitroxCertification[];
  /** `verified`: courses ahead that will issue a card (a softer blocker, never a clear). */
  certificationsInTraining?: readonly CertificationInTraining[];
  /** `verified`: the diver's own "not certified yet". */
  noCertificationDeclared?: boolean;
  /** `verified`: ended courses whose card would clear a level blocker. */
  coursesEnded?: readonly (CertificationInTraining & { tripId: string })[];
  /** `verified`: the instant "a course still ahead" is measured against. */
  now?: Date;
  /** `sale`: levels the diver is booked to be certified at before the boat leaves. */
  levelsInTraining?: readonly CertificationLevel[];
  /** `sale`: the rung the booker just typed; evidence for this decision only. */
  declaredLevel?: CertificationLevel | null;
  /** `sale`: the nitrox box the booker just ticked. */
  declaredNitrox?: boolean;
};

/**
 * `sale` for the level: clears on any row, typed rung, or course first. Else `insufficient` at the
 * highest card rung (courses never count), or `missing`.
 */
function saleLevelBlocker(
  evidence: StandingEvidence,
  minimumLevel: CertificationLevel,
): ReadinessBlocker | null {
  const rungs = [
    ...evidence.certifications.map((certification) => certification.level),
    ...(evidence.declaredLevel ? [evidence.declaredLevel] : []),
  ];
  const higher = (best: CertificationLevel | null, level: CertificationLevel) =>
    // mutation-ok: a tie in rank is the same level, so > and >= give the same level
    best === null || certificationRank(level) > certificationRank(best) ? level : best;
  const heldLevel = rungs.reduce<CertificationLevel | null>(higher, null);
  const reached = (evidence.levelsInTraining ?? []).reduce<CertificationLevel | null>(
    higher,
    heldLevel,
  );
  if (reached !== null && certificationRank(reached) >= certificationRank(minimumLevel)) {
    return null;
  }
  return heldLevel
    ? { code: "certification_insufficient", params: { requiredLevel: minimumLevel, heldLevel } }
    : { code: "certification_missing", params: { requiredLevel: minimumLevel } };
}

/** The standing against one level, at a threshold. Null when it clears. */
export function levelStanding(
  minimumLevel: CertificationLevel,
  evidence: StandingEvidence,
  threshold: StandingThreshold,
): ReadinessBlocker | null {
  if (threshold === "sale") return saleLevelBlocker(evidence, minimumLevel);
  const blocker = certificationBlocker(
    evidence.certifications,
    minimumLevel,
    evidence.certificationsInTraining ?? [],
    evidence.noCertificationDeclared ?? false,
    // mutation-ok: a Date is always truthy, so ?? and || pick the same side
    evidence.now ?? nowDate(),
  );
  return blocker ? withEndedCourse(blocker, minimumLevel, evidence.coursesEnded) : null;
}

/** The standing against one specialty, at a threshold. Null when it clears. */
function specialtyStanding(
  specialty: DiveSpecialty,
  evidence: StandingEvidence,
  threshold: StandingThreshold,
): ReadinessBlocker | null {
  if (threshold === "verified") {
    return specialtyBlocker(evidence.specialtyCertifications, specialty);
  }
  // A card of the specialty in any state can move before departure.
  return evidence.specialtyCertifications.some((card) => card.specialty === specialty)
    ? null
    : { code: "specialty_missing", params: { specialty } };
}

/** The standing against nitrox, at a threshold. Null when it clears. */
function nitroxStanding(
  evidence: StandingEvidence,
  threshold: StandingThreshold,
): ReadinessBlocker | null {
  if (threshold === "verified") return nitroxBlocker(evidence.nitroxCertifications);
  return evidence.nitroxCertifications.length > 0 || evidence.declaredNitrox
    ? null
    : { code: "nitrox_missing" };
}

/** Level, then each specialty, then nitrox: the blockers the demand leaves, at a threshold. */
export function standing(
  demand: StandingDemand,
  evidence: StandingEvidence,
  threshold: StandingThreshold,
): ReadinessBlocker[] {
  const blockers: (ReadinessBlocker | null)[] = [];
  if (demand.minimumCertificationLevel) {
    blockers.push(levelStanding(demand.minimumCertificationLevel, evidence, threshold));
  }
  for (const specialty of demand.requiredSpecialties) {
    blockers.push(specialtyStanding(specialty, evidence, threshold));
  }
  if (demand.requiresNitrox) blockers.push(nitroxStanding(evidence, threshold));
  return blockers.filter((blocker): blocker is ReadinessBlocker => blocker !== null);
}
