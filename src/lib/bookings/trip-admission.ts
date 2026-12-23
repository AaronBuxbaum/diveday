import type {
  Certification,
  CertificationAgency,
  DiveSpecialty,
  NitroxCertification,
  SpecialtyCertification,
} from "@/db/schema";
import {
  type CertificationLevel,
  levelStanding,
  type ReadinessBlocker,
  type StandingEvidence,
  standing,
} from "@/lib/boarding/readiness";
import { certificationRank } from "@/lib/certifications/certification-levels";
import { isOneOf } from "@/lib/platform/is-one-of";
import { keysOf } from "@/lib/platform/typed-record";
import {
  markedTrainingRequirement,
  type TrainingDiveCourse,
  type TrainingDiveReach,
  type TripLevelRequirement,
} from "@/lib/training/training-mark";
import {
  type Requirement,
  requirementDemandsNothing,
  unionRequirements,
} from "@/lib/waivers/requirement";
import { isDiver, type ParticipantType } from "./participant-types";

/**
 * Can this diver be sold a seat on this trip at all? The booking-time half of the cert gate, asking
 * "could this diver ever be cleared?" where readiness asks "cleared now?". Only a settled
 * impossibility refuses; absence of evidence admits (H-20260724-certification-levels-agency-rules).
 * Every certification row is evidence here whatever its status, the diver's own declaration included
 * (H-20260803-booking-time-trip-admission, H-20260820-shophasadjudicated-src-lib-trip): this is not an
 * enforcement boundary. Readiness clears only on `verified`, and `recordSelfDeclaredCards` never writes
 * a claim over a real card.
 */

/** The diver's certification evidence at this shop, as the db layer hands it up. */
export type TripAdmissionEvidence = {
  certifications: readonly Certification[];
  specialtyCertifications: readonly SpecialtyCertification[];
  nitroxCertifications: readonly NitroxCertification[];
  /** Levels a course certifies before the trip starts; the seat sells, readiness waits for the card. */
  levelsInTraining?: readonly CertificationLevel[];
  /**
   * Course seats a staff training mark could name here, with an instructor aboard. Readiness lowers only
   * a site's level for them (`trainingDiveSiteRequirement`), so the sale lowers exactly as far.
   */
  trainingDives?: readonly TrainingDiveCourse[];
  /** How far `trainingDives` lower (`trainingDiveReach`); `site` when omitted. */
  trainingDiveReach?: TrainingDiveReach;
};

/**
 * Why the sale was refused: the ladder's blockers at the `sale` threshold, in ladder order —
 * `certification_insufficient` (`heldLevel` may be the rung just typed, never persisted),
 * `certification_missing`, `specialty_missing` per specialty, `nitrox_missing`. Each is raised only
 * where `verified` would raise it too, so admission never refuses what readiness would clear.
 */
export type TripAdmissionRefusal = ReadinessBlocker[];

/** Whether the shortfall is the level alone: the one refusal a booker's answer may be advised on. */
export function refusalIsLevelOnly(refusal: TripAdmissionRefusal): boolean {
  return (
    refusal.length > 0 && refusal.every((blocker) => blocker.code.startsWith("certification_"))
  );
}

export type TripAdmission = { admitted: true } | { admitted: false; refusal: TripAdmissionRefusal };

const ADMITTED: TripAdmission = { admitted: true };

/**
 * Whether anything on the record says what this diver holds: any live row, declarations included.
 * A diver with zero rows is still unknown and books (H-20260724-certification-levels-agency-rules).
 */
function shopHasAdjudicated(certifications: readonly Certification[]): boolean {
  return certifications.length > 0;
}

/** What a person said on the form just submitted; deliberately not a `Certification`, so it is never stored as one by accident. */
export type SelfDeclaration = {
  level?: CertificationLevel | null;
  /** Agency and number, for a human to pre-check; nothing here reads them, and no refusal ever may. */
  agency?: CertificationAgency | null;
  identifier?: string | null;
  nitrox?: boolean;
};

export type TripAdmissionInput = {
  /** The trip's requirement row or null; `minimumCertificationIsDefault` lets a training mark lower a default level. */
  requirement: TripLevelRequirement | null;
  /** Every dive site the trip visits, already folded into one gate (`combineSiteRequirements`). */
  siteRequirement: Requirement | null;
  evidence: TripAdmissionEvidence;
  /**
   * Attached to an existing person on a guess (H-20260724-one-person-per-email): those cards are not read
   * and the seat admits; readiness fails closed on the same flag.
   */
  identityUnconfirmed?: boolean;
  /**
   * What the buyer just said about themselves: read for this decision and persisted only on success, so
   * a refused submission writes nothing, and it works before a new diver's `people` row exists.
   */
  declared?: SelfDeclaration;
  /**
   * This trip is a course session: the course's own prerequisite rules (`createBookingRecord`'s
   * `course_prerequisite`, fail-closed), so the sites' gates are not added here — a course is taught at
   * the sites it certifies for. Readiness still shows the site's blockers to the instructor.
   */
  courseSession?: boolean;
  /** ADR 20261007-participant-types: snorkelers and riders are asked for no card, as readiness composes it. */
  participantType: ParticipantType;
};

/** The one place a booking decides whether cert gates make the seat impossible, via `createBookingRecord`. */
export function decideTripAdmission(input: TripAdmissionInput): TripAdmission {
  // A course session's rule is the course's own, checked upstream.
  if (input.courseSession) return ADMITTED;
  // Not diving: no card is being bought.
  if (!isDiver(input.participantType)) return ADMITTED;

  // Trip and sites folded: strictest level, union of specialties, nitrox if either wants it. No row is not no gate.
  const effective = unionRequirements(input.requirement, input.siteRequirement);
  // mutation-ok: with nothing demanded the ladder below raises no blocker, so skipping this early admit changes no answer
  if (requirementDemandsNothing(effective)) return ADMITTED;

  // Fail-open on absence of evidence (H-20260724-one-person-per-email): the matched person's cards are
  // not the booker's. Readiness raises `identity_unconfirmed` and fails closed until a staffer confirms.
  if (input.identityUnconfirmed) return ADMITTED;

  // A stated card is taken at its word before the boat (H-20260803-booking-time-trip-admission); readiness
  // requires a sighting. Not an enforcement boundary: the refusal tells the buyer at the sale what the trip needs.
  const evidence = input.evidence;
  const certifications = evidence.certifications;
  const specialtyCertifications = evidence.specialtyCertifications;
  const nitroxCertifications = evidence.nitroxCertifications;
  // mutation-ok: a declared level is a rung name, never falsy, so ?? and || agree
  const declaredLevel = input.declared?.level ?? null;
  const declaredNitrox = Boolean(input.declared?.nitrox);
  // A diver who names a rung is judged on their own words, no longer an unknown stranger.
  if (!shopHasAdjudicated(certifications) && !declaredLevel && !declaredNitrox) return ADMITTED;

  // The ladder at the sale threshold: the strongest thing said about the diver, from any direction.
  const sale: StandingEvidence = {
    certifications,
    specialtyCertifications,
    nitroxCertifications,
    declaredLevel,
    declaredNitrox,
    levelsInTraining: evidence.levelsInTraining,
  };
  const blockers = standing(effective, sale, "sale");
  // A course seat a staff mark could make a training dive clears the level only, and only a site's
  // (or a default) level, as readiness lowers it (`tripAndSiteSides`, `trainingDiveReach`).
  const markWouldClear =
    effective.minimumCertificationLevel !== null &&
    (evidence.trainingDives ?? []).some((course) => {
      const marked = markedTrainingRequirement(
        input.requirement,
        input.siteRequirement,
        course,
        // mutation-ok: the reach is the word site or default, never falsy, so ?? and || agree
        evidence.trainingDiveReach ?? "site",
      ).minimumCertificationLevel;
      return marked === null || levelStanding(marked, sale, "sale") === null;
    });
  const refusal = markWouldClear
    ? blockers.filter((blocker) => !blocker.code.startsWith("certification_"))
    : blockers;
  return refusal.length === 0 ? ADMITTED : { admitted: false, refusal };
}

/** Every value a refusal's params can hold; an exhaustive `Record` so a new rung or specialty is a type error. */
const LEVEL_CODES: Record<CertificationLevel, true> = {
  open_water: true, // mutation-ok: only the key is read, never the value
  advanced_open_water: true, // mutation-ok: only the key is read, never the value
  rescue: true, // mutation-ok: only the key is read, never the value
  divemaster: true, // mutation-ok: only the key is read, never the value
  instructor: true, // mutation-ok: only the key is read, never the value
};

const SPECIALTY_CODES: Record<DiveSpecialty, true> = {
  deep: true, // mutation-ok: only the key is read, never the value
  wreck: true, // mutation-ok: only the key is read, never the value
  night: true, // mutation-ok: only the key is read, never the value
  drysuit: true, // mutation-ok: only the key is read, never the value
  cavern: true, // mutation-ok: only the key is read, never the value
};

/** The four sale-threshold blockers with their params and ladder place; anything else was not written by the encoder. */
const REFUSAL_CODES = {
  certification_insufficient: { rank: 0, params: ["requiredLevel", "heldLevel"] },
  certification_missing: { rank: 0, params: ["requiredLevel"] },
  specialty_missing: { rank: 1, params: ["specialty"] },
  nitrox_missing: { rank: 2, params: [] },
} as const satisfies Partial<
  Record<
    ReadinessBlocker["code"],
    { rank: number; params: readonly ("requiredLevel" | "heldLevel" | "specialty")[] }
  >
>;

type RefusalCode = keyof typeof REFUSAL_CODES;

/** Between blockers: unreserved in a URI, and in no code or param. */
const BLOCKER = "~";
/** Between a blocker's code and its params, for the same reason. */
const PARAM = "-";

/**
 * The refusal flattened into one query-param value, in ladder order, since a staff seating redirects
 * and the URL is the only channel. Codes, never words; staff-only. The codec, not the credential:
 * `src/lib/bookings/trip-admission-gate.ts` binds it with an HMAC.
 */
export function encodeTripAdmissionRefusal(refusal: TripAdmissionRefusal): string {
  return refusal
    .map(({ code, params: held }) => {
      // mutation-ok: a code outside the table reads undefined from it either way
      const shape = isOneOf(keysOf(REFUSAL_CODES), code) ? REFUSAL_CODES[code] : undefined;
      // mutation-ok: a param is a non-empty code or absent, so ?? and || both give an empty string for absent
      const params = shape ? shape.params.map((name) => held?.[name] ?? "") : [];
      return [code, ...params].join(PARAM);
    })
    .join(BLOCKER);
}

function decodeBlocker(item: string): (ReadinessBlocker & { code: RefusalCode }) | null {
  const [code, ...values] = item.split(PARAM);
  if (!isOneOf(keysOf(REFUSAL_CODES), code)) return null;
  const shape = REFUSAL_CODES[code];
  if (values.length !== shape.params.length) return null;
  const params: NonNullable<ReadinessBlocker["params"]> = {};
  for (const [index, name] of shape.params.entries()) {
    const value = values[index];
    if (name === "specialty") {
      if (!isOneOf(keysOf(SPECIALTY_CODES), value)) return null;
      params.specialty = value;
    } else {
      if (!isOneOf(keysOf(LEVEL_CODES), value)) return null;
      params[name] = value;
    }
  }
  // The sale only says "holds {held}, needs {required}" when held is below it.
  if (
    params.requiredLevel &&
    params.heldLevel &&
    certificationRank(params.heldLevel) >= certificationRank(params.requiredLevel)
  ) {
    return null;
  }
  return shape.params.length > 0 ? { code, params } : { code };
}

/**
 * The inverse over an attacker-supplied query: anything the encoder would not write is null (unknown
 * codes, wrong order, repeats), never half-decoded. `string[]` is a real Next shape (`?gate=a&gate=b`).
 */
export function decodeTripAdmissionRefusal(
  value: string | readonly string[] | undefined | null,
): TripAdmissionRefusal | null {
  if (typeof value !== "string" || !value) return null;
  const refusal: ReadinessBlocker[] = [];
  // mutation-ok: ranks start at 0, so any start below 0 orders the first blocker the same way
  let lastRank = -1;
  const specialties = new Set<string>();
  for (const item of value.split(BLOCKER)) {
    const blocker = decodeBlocker(item);
    if (!blocker) return null;
    const rank = REFUSAL_CODES[blocker.code].rank;
    // Level, then specialties, then nitrox; only specialties repeat, each once.
    if (rank < lastRank || (rank === lastRank && rank !== 1)) return null;
    if (blocker.params?.specialty) {
      if (specialties.has(blocker.params.specialty)) return null;
      specialties.add(blocker.params.specialty);
    }
    lastRank = rank;
    refusal.push(blocker);
  }
  return refusal;
}
