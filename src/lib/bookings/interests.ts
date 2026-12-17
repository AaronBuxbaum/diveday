import type { DiveSpecialty, Interest } from "@/db/schema";
import {
  type CertificationLevel,
  type CertRequirementSource,
  certificationRank,
} from "@/lib/boarding/readiness";
import { requirementDemandsNothing } from "@/lib/waivers/requirement";

/**
 * **Who wants in** (ADR 20261017-one-interest-with-a-scope): the framework-free half
 * of the `interests` table. An interest is a person who asked for a seat; it reserves
 * nothing and never reaches a manifest. Staff see **Who wants in**, never the table's name.
 */

export type InterestScope = Interest["scope"];
export type InterestAskedBy = Interest["askedBy"];

/**
 * The mail class of an offer (H-20261006-staff-trip-invitation-service; 16 CFR
 * 316.2): service (the diver's own ask, answered where they asked) reaches them
 * whatever their courtesy setting; commercial (anything the shop chose: a cold
 * invitation, a carried row, the last-minute list, a deal) carries the
 * unsubscribe and the cold-send window. `parentScope`: the scope this offer row
 * was copied from, null for the diver's own row.
 */
export function offerMailClass(input: {
  scope: InterestScope;
  askedBy: InterestAskedBy;
  parentScope?: InterestScope | null;
  carriesDeal?: boolean;
}): "service" | "commercial" {
  if (input.carriesDeal || input.askedBy !== "diver") return "commercial";
  if (input.scope === "date") return "service";
  if (input.scope !== "departure") return "commercial";
  const parent = input.parentScope ?? null;
  return parent === null || parent === "date" ? "service" : "commercial";
}

/** The name and address to show for an interest: the person's, else the snapshot it kept. */
export function interestContact(row: {
  interest: { name: string | null; email: string | null };
  person: { fullName: string; email: string | null } | null;
}): { name: string | null; email: string | null } {
  return {
    name: row.person?.fullName ?? row.interest.name,
    email: row.person?.email ?? row.interest.email,
  };
}

/** The anytime half (ADRs 20261017-one-interest-with-a-scope, 20260727-last-minute-fill-promos). */

export type LastMinuteListWindow = {
  /** Date-only (YYYY-MM-DD), or null for "no lower bound." */
  availableFrom: string | null;
  /** Date-only (YYYY-MM-DD), or null for "no upper bound." */
  availableUntil: string | null;
};

/** Whether a trip on `tripDateIso` (shop-local date) falls in the diver's window; an absent bound is open. */
export function lastMinuteEntryMatchesTripDate(
  entry: LastMinuteListWindow,
  tripDateIso: string,
): boolean {
  if (entry.availableFrom && tripDateIso < entry.availableFrom) return false;
  if (entry.availableUntil && tripDateIso > entry.availableUntil) return false;
  return true;
}

/**
 * A trip's own wait-listers first, longest wait first, then everyone else in
 * order. Only mail order: a wait list is not a queue (ADR 20260813-wait-list-is-a-lead-list).
 */
export function orderLastMinuteRecipients<T extends { person: { id: string } }>(
  matches: readonly T[],
  waitlistedPersonIds: readonly string[],
): T[] {
  const position = new Map(waitlistedPersonIds.map((id, index) => [id, index]));
  return [...matches].sort((a, b) => {
    const aPos = position.get(a.person.id);
    const bPos = position.get(b.person.id);
    if (aPos !== undefined && bPos !== undefined) return aPos - bPos;
    if (aPos !== undefined) return -1;
    if (bPos !== undefined) return 1;
    return 0;
  });
}

/** Rows the staff panel draws; safe because those below the bar are lifted first. */
export const LAST_MINUTE_RECIPIENT_PREVIEW_LIMIT = 10;

/**
 * A recipient's level on file and whether they said they hold no card: silence
 * and "not certified yet" land a diver in opposite places.
 */
export type LastMinuteRecipientLevel = {
  certification: {
    level: CertificationLevel | null;
    noCertificationDeclared: boolean;
    /** An enriched-air card on file, claimed or verified. Absent reads as none. */
    nitrox?: boolean;
  } | null;
  /** The specialty cards on file. Absent reads as none. */
  specialties?: readonly DiveSpecialty[];
};

/**
 * The departure's effective gate (`unionRequirements`), as admission and
 * readiness enforce it; the whole shape, since a no-card joiner is below a card
 * requirement no level compares against.
 */
export type LastMinuteDepartureBar = CertRequirementSource;

/**
 * One drawn row and whether it is below this departure's bar, returned so the
 * ordering and the row's words cannot disagree. False when there is no bar.
 */
export type LastMinuteRecipientRow<T> = {
  recipient: T;
  belowRequirement: boolean;
};

export type LastMinuteRecipientReview<T> = {
  /** The first `limit` recipients, risky ones first, each with its own verdict. */
  shown: LastMinuteRecipientRow<T>[];
  /** How many the cap left out — stated, never silently dropped. */
  hidden: number;
  total: number;
  /**
   * Recipients below the trip's minimum: a level on file that ranks under it,
   * or a diver who said they hold no card at all.
   */
  below: number;
  /** Recipients who answered nothing — the optional question, skipped. */
  notSaid: number;
};

/** Whether the departure asks for anything, not only a level: a Deep-and-nitrox charter often leaves it blank. */
function demandsAnything(requirement: LastMinuteDepartureBar | null): boolean {
  return !requirementDemandsNothing(requirement);
}

export function ranksBelow(
  recipient: LastMinuteRecipientLevel,
  requirement: LastMinuteDepartureBar | null,
): boolean {
  const level = recipient.certification?.level;
  // A stated "I hold no card" is below every bar, including card-only ones, with
  // no ranking (ADR 20260814-self-declared-cards). Only while no level has landed.
  if (!level) {
    return (
      recipient.certification?.noCertificationDeclared === true && demandsAnything(requirement)
    );
  }
  const requiredLevel = requirement?.minimumCertificationLevel ?? null;
  if (!requiredLevel) return false;
  return certificationRank(level) < certificationRank(requiredLevel);
}

export type CourseTargetInfo = {
  slug?: string | null;
  title?: string | null;
  sourceTemplateSlug?: string | null;
  minimumCertificationLevel?: CertificationLevel | null;
  isIntroCourse?: boolean | null;
};

/**
 * Returns the target certification level a course confers, or "intro" / "specialty" / null.
 */
function courseTargetCertificationLevel(
  course: CourseTargetInfo,
): CertificationLevel | "intro" | "specialty" | null {
  const slug = (course.sourceTemplateSlug || course.slug || "").toLowerCase();
  const title = (course.title || "").toLowerCase();

  if (
    course.isIntroCourse ||
    slug.includes("discover-scuba") ||
    title.includes("discover scuba") ||
    title.includes("try scuba")
  ) {
    return "intro";
  }
  if (
    slug === "open-water-diver" ||
    slug.startsWith("open-water") ||
    (title.includes("open water") && !title.includes("advanced"))
  ) {
    return "open_water";
  }
  if (
    slug === "advanced-open-water-diver" ||
    slug.startsWith("advanced-open-water") ||
    title.includes("advanced open water")
  ) {
    return "advanced_open_water";
  }
  if (slug === "rescue-diver" || slug.startsWith("rescue") || title.includes("rescue")) {
    return "rescue";
  }
  if (slug === "divemaster" || title.includes("divemaster")) {
    return "divemaster";
  }
  if (slug === "instructor" || title.includes("instructor")) {
    return "instructor";
  }
  return "specialty";
}

/**
 * Whether a last-minute list recipient is eligible to receive a deal for a departure.
 *
 * - Non-course departures: Never sent to someone below the departure's minimum.
 * - Courses: ONLY sent to those who would achieve the level if they took the course
 *   (e.g., Open Water -> only uncertified divers; Advanced -> only Open Water divers; Rescue -> only Advanced divers).
 */
export function isRecipientEligibleForDeal(
  recipient: LastMinuteRecipientLevel,
  requirement: LastMinuteDepartureBar | null,
  course?: CourseTargetInfo | null,
): boolean {
  const level = recipient.certification?.level ?? null;
  const noCert = recipient.certification?.noCertificationDeclared === true || level === null;

  if (course) {
    const target = courseTargetCertificationLevel(course);
    if (target === "intro" || target === "open_water") {
      // Intro courses and Open Water certification courses are only for uncertified divers
      return noCert;
    }
    if (target === "advanced_open_water") {
      // Advanced Open Water: only for divers with Open Water certification
      return level === "open_water";
    }
    if (target === "rescue") {
      // Rescue Diver: only for divers with Advanced Open Water certification
      return level === "advanced_open_water";
    }
    if (target === "divemaster") {
      // Divemaster: only for divers with Rescue Diver certification
      return level === "rescue";
    }
    if (target === "instructor") {
      // Instructor: only for divers with Divemaster certification
      return level === "divemaster";
    }
    // Specialty courses or custom courses: diver must meet any required prerequisites
    return !ranksBelow(recipient, requirement);
  }

  // Non-course departure: not below the minimum, and holding the cards it asks for.
  if (!holdsRequiredCards(recipient, requirement)) return false;
  if (requirement?.minimumCertificationLevel) {
    if (noCert) return false;
    return certificationRank(level) >= certificationRank(requirement.minimumCertificationLevel);
  }
  if (demandsAnything(requirement) && recipient.certification?.noCertificationDeclared === true) {
    return false;
  }
  return !ranksBelow(recipient, requirement);
}

/** Every specialty card the departure asks for, and an enriched-air card when it asks for one. */
function holdsRequiredCards(
  recipient: LastMinuteRecipientLevel,
  requirement: LastMinuteDepartureBar | null,
): boolean {
  const held = new Set(recipient.specialties ?? []);
  if ((requirement?.requiredSpecialties ?? []).some((specialty) => !held.has(specialty))) {
    return false;
  }
  return !requirement?.requiresNitrox || recipient.certification?.nitrox === true;
}

/**
 * Filters a list of last-minute recipients to only those eligible for the departure / course.
 */
export function filterEligibleLastMinuteRecipients<T extends LastMinuteRecipientLevel>(
  recipients: readonly T[],
  requirement: LastMinuteDepartureBar | null,
  course?: CourseTargetInfo | null,
): T[] {
  return recipients.filter((recipient) =>
    isRecipientEligibleForDeal(recipient, requirement, course),
  );
}

/**
 * What the staffer needs to know before sending: who to draw first, who is
 * below the departure's bar, how many were left out, and the summary's counts.
 * Anyone below the effective minimum is lifted to the top, so the cap can never
 * hide the names that should stop a send. Only the ladder is compared; a
 * no-card joiner is below any requirement. Informs only (ADR 20260814-self-declared-cards).
 */
export function reviewLastMinuteRecipients<T extends LastMinuteRecipientLevel>(
  recipients: readonly T[],
  requirement: LastMinuteDepartureBar | null,
  limit: number = LAST_MINUTE_RECIPIENT_PREVIEW_LIMIT,
): LastMinuteRecipientReview<T> {
  const below: LastMinuteRecipientRow<T>[] = [];
  const rest: LastMinuteRecipientRow<T>[] = [];
  let notSaid = 0;
  for (const recipient of recipients) {
    // Silence only: a "not certified yet" answer is not counted as no reply.
    if (!recipient.certification?.level && !recipient.certification?.noCertificationDeclared) {
      notSaid += 1;
    }
    // One evaluation of "is this person under the bar", feeding both the
    // ordering and the row's own words — never two.
    if (ranksBelow(recipient, requirement)) below.push({ recipient, belowRequirement: true });
    else rest.push({ recipient, belowRequirement: false });
  }
  const ordered = [...below, ...rest];
  const shown = ordered.slice(0, Math.max(limit, 0));
  return {
    shown,
    hidden: ordered.length - shown.length,
    total: recipients.length,
    below: below.length,
    notSaid,
  };
}
