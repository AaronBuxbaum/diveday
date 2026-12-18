import type { DiveSpecialty } from "@/db/schema";
import {
  type AboardBlockerKind,
  READINESS_BLOCKERS,
  type ReadinessBlockerCode,
} from "@/lib/boarding/readiness-blocker-codes";
import type { CertificationLevel } from "@/lib/certifications/certification-levels";

/** Placeholder data for a blocker's translated message; which fields are set depends on `code`. */
export type ReadinessBlockerParams = {
  requiredLevel?: CertificationLevel;
  /** The highest usable recorded rung beside `certification_insufficient`; see heldUnverified. */
  heldLevel?: CertificationLevel;
  /** The recorded lower card is awaiting verification, never boarding evidence. */
  heldUnverified?: boolean;
  specialty?: DiveSpecialty;
  age?: number;
  minimumAge?: number;
  /** The shop's own title for an unsigned course form — the shop's words, not DiveDay's. */
  formTitle?: string;
  /** The age a form is bounded at when no birth date is held, so the line names the birthday as the fix. */
  formMaxAge?: number;
  /** The ended course session that should have certified this level. */
  endedCourseTripId?: string;
};

export type ReadinessBlocker = { code: ReadinessBlockerCode; params?: ReadinessBlockerParams };

/** Worst first, so a group can be ordered and a single diver reduced to one. */
const ABOARD_KIND_ORDER: readonly AboardBlockerKind[] = [
  "medical",
  "unknown",
  "certification",
  "payment",
];

export function aboardBlockerKind(blockers: readonly ReadinessBlocker[]): AboardBlockerKind | null {
  const kinds = new Set(blockers.map((blocker) => READINESS_BLOCKERS[blocker.code].aboard));
  // mutation-ok: find gives undefined or a non-empty kind name, so ?? and || both turn undefined into null
  return ABOARD_KIND_ORDER.find((kind) => kinds.has(kind)) ?? null;
}

/** The two booking states; words and tone from `src/i18n/readiness-labels.ts`. */
export type ReadinessStatus = "ready" | "blocked";

export type ReadinessResult = {
  status: ReadinessStatus;
  blockers: ReadinessBlocker[];
};

/** A card a booked course will issue; an ended course without a card is no longer "in training". */
export type CertificationInTraining = {
  level: CertificationLevel;
  finishesAt: Date;
};
