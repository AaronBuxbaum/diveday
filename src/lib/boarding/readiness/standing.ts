import type {
  Certification,
  DiveSpecialty,
  NitroxCertification,
  SpecialtyCertification,
} from "@/db/schema";
import {
  type CertificationLevel,
  certificationRank,
} from "@/lib/certifications/certification-levels";
import { nowDate } from "@/lib/time/clock";
import type { Requirement } from "@/lib/waivers/requirement";
import type { CertificationInTraining, ReadinessBlocker, ReadinessBlockerCode } from "./blockers";
import {
  hasVerifiedCertificationAtLeast,
  isUnsightedSelfDeclaration,
  validVerifiedCertification,
} from "./cards";

/**
 * The blocker codes an ended course's card would clear, and so may name it.
 * Not a self-declared card: the diver's own word is checked against the card
 * they named, so verifying it is the fix (agency review G6).
 */
const ENDED_COURSE_CODES: ReadonlySet<ReadinessBlockerCode> = new Set([
  "certification_missing",
  "certification_insufficient",
  "certification_not_yet",
]);

/**
 * Names the latest ended course session that certifies at least the level on
 * a blocker its card would clear. The code is unchanged and the
 * blocker stands: this only says where the fix is.
 */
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
  // `pending` means **the shop is holding something it can look up** — a card
  // number is on file, waiting on the agency check. A still-unsighted
  // self-declaration *with no number* is `pending` too but the shop is holding
  // nothing at all, so it is excluded here and answered by its own code below.
  // Conflating the two told the diver on /ready "your card is with the shop for
  // verification" about a card that does not exist, and simultaneously withdrew
  // the card-entry form that was their only way to send one
  // (`CERT_ENTRY_CODES`) — a diver who ticked a dropdown was left with no move
  // and arrived at the dock without a card.
  //
  // The exclusion is about the **number**, not the stamp, which is why it asks
  // for both. When a diver types their card in on `/ready`, the row is stamped
  // `selfDeclaredAt` (so a staffer's one-tap promote still demands a sighting —
  // `security-reviewer`, 2026-08-20) *and* carries an identifier. That is a
  // number with the shop awaiting review, so it belongs here: reading it as a
  // bare claim re-offered the entry form to a diver who had just filled it in,
  // and re-typing the same number is refused by the unique index anyway.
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
  // **Booked on the course that gets them there.** Below a card on file at
  // the level (that card is the stronger path) and above every "not
  // certified" answer: a fun dive booked for the morning after an Open Water
  // course is a plan, not a problem, and reading it as one buries the divers
  // who really are booked above their card. Only a course still ahead counts;
  // see `CertificationInTraining`.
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
  // A submitted number below the requirement is still on file. Keep it
  // blocked and distinguish its unverified level from both a verified card
  // and no record. Numberless declarations retain their own entry path below.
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
  // **The diver's own "not yet"**, below every card the shop holds and every
  // course that gets them there: a verified card, a number waiting on review
  // or a course finishing first all answer more than the statement does. Above
  // a bare self-declared level and plain `missing`, because it is the one
  // answer that tells the desk what conversation to have before the day.
  if (noCertificationDeclared) {
    return { code: "certification_not_yet", params: { requiredLevel: minimumLevel } };
  }
  // Below every state backed by something the shop holds, and above plain
  // `missing` only because it can say more: the diver told us a level and gave
  // no number, so nobody has anything to look up. Both are "the shop is holding
  // nothing usable". The declared level can wait for check-in, with optional
  // number entry; a missing level still asks for an answer. A claim that
  // *does* carry a number was answered as `pending` above.
  if (
    certifications.some(
      (certification) => isUnsightedSelfDeclaration(certification) && !certification.identifier,
    )
  ) {
    return { code: "certification_self_declared" };
  }
  return { code: "certification_missing" };
}

/**
 * Does this diver hold a card that clears the gate for this specialty?
 *
 * Exported so the drysuit rental advisory (`src/lib/safety/drysuit-card.ts`) asks the
 * card exactly the question the gate asks. An advisory drawing its own line
 * would be a second answer about the same plastic, and the two would drift.
 */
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
 * A specialty is a yes/no gate: only a verified, unexpired card of that exact
 * specialty clears it. Every other state fails closed with a specific reason.
 *
 * An *imported* card is the one place a specialty is stricter than the level
 * ladder (ADR 20260725-import-specialty-cards). A migrated ladder card clears
 * its requirement on `verified` alone, because the prior system's cert record
 * is evidence the diver is carded at all. A specialty authorizes a materially
 * riskier dive — deep gates depth past 18 m — so a card that has only ever been
 * a cell in a spreadsheet holds the gate until a staffer taps the one-tap
 * confirm that stamps `reviewedAt`. Boarding is never what waits: the gate is
 * on the specialty dive, and confirming is one tap on the diver's record.
 */
function specialtyBlocker(
  specialtyCertifications: readonly SpecialtyCertification[],
  specialty: DiveSpecialty,
): ReadinessBlocker | null {
  if (holdsSpecialtyCard(specialtyCertifications, specialty)) return null;
  const cards = specialtyCertifications.filter((card) => card.specialty === specialty);
  // Ahead of `pending` and `missing`: this diver is one tap from cleared, and
  // saying so is what turns a blocker into an action a staffer can take. The
  // `verified` check keeps the two blockers from overlapping — an imported card
  // is written `verified`, so a `pending` card is a capture awaiting review and
  // gets that message instead. Either way the gate stays shut.
  if (cards.some((card) => card.status === "verified" && card.importedAt && !card.reviewedAt)) {
    return { code: "specialty_import_unconfirmed", params: { specialty } };
  }
  if (cards.some((card) => card.status === "pending")) {
    return { code: "specialty_pending", params: { specialty } };
  }
  return { code: "specialty_missing", params: { specialty } };
}

/**
 * Nitrox is a yes/no gate cleared only by a verified enriched-air card. Its
 * evidence is a nitrox card (`cards`, kind = nitrox; it also gates the mix request), and those
 * cards carry no expiry — so there is no expired state, only missing/pending.
 */
function nitroxBlocker(
  nitroxCertifications: readonly NitroxCertification[],
): ReadinessBlocker | null {
  if (nitroxCertifications.some((card) => card.status === "verified")) return null;
  // Same split as the level ladder above: a bare tick on a public opt-in is not
  // a card in a staffer's hand, so it must not tell the diver their nitrox card
  // is with the shop.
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
 * **The evidence ladder: where a diver stands against what a departure demands.**
 *
 * Readiness (does this diver board?) and admission (is this seat sold?) read
 * the same card rows against the same demand; they differ only in how far up
 * the ladder a row must stand to count. A threshold is that one choice, and
 * never a second body:
 *
 * - `verified` (boarding): a verified, unexpired card, and for a specialty a
 *   confirmed one. Everything softer is a named blocker.
 * - `sale` (booking, `decideTripAdmission`): a row in any state, the rung the
 *   booker just typed, or a course that certifies it first. Only a settled
 *   impossibility is a blocker (`certification_insufficient`/`_missing`,
 *   `specialty_missing`, `nitrox_missing`).
 *
 * Every clearing rule of `verified` also clears at `sale`, so admission is never
 * stricter than readiness by construction (`readiness.test.ts` pins the ladder,
 * `trip-admission.test.ts` the product). The order of the returned blockers is
 * the order readiness lists them: level, specialties, nitrox.
 */
type StandingThreshold = "verified" | "sale";

/** What a departure asks of the diver in the water; a `Requirement` fits. */
type StandingDemand = Pick<
  Requirement,
  "minimumCertificationLevel" | "requiredSpecialties" | "requiresNitrox"
>;

/**
 * The rows a standing reads. A field a threshold does not read is ignored by
 * it, so a caller states what it knows and the threshold picks.
 */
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
 * `sale` for the level: clears when any row, the typed rung, or a course
 * finishing first reaches it. Otherwise `insufficient` naming the highest rung
 * stood on (a course is not a card, so it never counts toward `heldLevel`), or
 * `missing` naming the rung asked for when nothing names a rung at all.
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
  // A card of the right specialty in any state: pending review, or imported
  // and awaiting a one-tap confirm, both move before departure.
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
