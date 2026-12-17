import type { SiteCertRequirement } from "@/lib/boarding/readiness";
import type { DiveSiteDifficulty } from "@/lib/sites/dive-site-difficulty";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { hasSailed } from "@/lib/trips/trips";
import { requirementWithin } from "@/lib/waivers/requirement";

/**
 * The right departure for a diver with a doubt, not only the next open seat (ADR 20260904-reef-all-the-way-down, D01).
 * Guidance, never eligibility: every reason points at a departure asking less, or the same on another day; no `harder` code exists. Admission and readiness stay where they are.
 * Every reason is a printed fact; nothing is inferred about the anonymous reader. Shop experience tags (D02) would rank above `same_course` once they exist.
 */
export type WorthALookReason =
  | "same_course"
  | "same_site"
  | "gentler"
  | "same_time_of_day"
  | "more_room";

const REASON_RANK: readonly WorthALookReason[] = [
  "same_course",
  "same_site",
  "gentler",
  "same_time_of_day",
  "more_room",
];

export type WorthALookDeparture = {
  tripId: string;
  title: string;
  startsAt: Date;
  seatsOpen: number;
  reason: WorthALookReason;
  /** Carried, so the label and `same_time_of_day` agree where noon is. */
  partOfDay: PartOfDay;
  /** Null on another day; "same site, another day" is wrong for a second boat the same morning. */
  sameDay: "earlier" | "later" | null;
};

export type WorthALookSubject = {
  tripId: string;
  courseId: string | null;
  diveSiteId: string | null;
  /** Null when the shop has not rated it. */
  difficultyLevel: DiveSiteDifficulty | null;
  startsAt: Date;
  seatsOpen: number;
  /** A suggestion may never ask more than the departure being read. */
  requirement?: SiteCertRequirement | null;
  /** A course asking no card (Discover Scuba, Open Water): only another session of the same course is offered. */
  opensToUncertified?: boolean;
};

export type WorthALookCandidate = WorthALookSubject & { title: string };

export type PartOfDay = "morning" | "afternoon" | "evening";

function partOfDay(startsAt: Date, timeZone: string): PartOfDay {
  const { hour } = utcToWallTime(startsAt, timeZone);
  if (hour < 12) return "morning";
  return hour < 17 ? "afternoon" : "evening";
}

function sameDayRelation(
  subject: Date,
  candidate: Date,
  timeZone: string,
): "earlier" | "later" | null {
  const a = utcToWallTime(subject, timeZone);
  const b = utcToWallTime(candidate, timeZone);
  if (a.year !== b.year || a.month !== b.month || a.day !== b.day) return null;
  return candidate.getTime() < subject.getTime() ? "earlier" : "later";
}

/** No higher rung, nitrox or specialty than the read boat, so nobody is pointed at a refusal at the dock. Guidance only. */
export function asksNoMoreThan(
  candidate: SiteCertRequirement | null | undefined,
  ceiling: SiteCertRequirement | null | undefined,
): boolean {
  return requirementWithin(candidate, ceiling);
}

/** One direction only; an unrated site is never guessed at. */
function isGentler(
  subject: DiveSiteDifficulty | null,
  candidate: DiveSiteDifficulty | null,
): boolean {
  return candidate === "beginner" && (subject === "intermediate" || subject === "advanced");
}

/** Two seats is where a pair starts doing arithmetic. */
const TIGHT_SEATS = 2;

/** Each carrying a different reason, soonest first: two rows with one reason are one suggestion twice. Two by default, as `similarDepartures`. */
export function worthALook(input: {
  subject: WorthALookSubject;
  candidates: readonly WorthALookCandidate[];
  timeZone: string;
  limit?: number;
  now?: Date;
}): WorthALookDeparture[] {
  const limit = input.limit ?? 2;
  if (limit <= 0) return [];
  const now = input.now ?? nowDate();
  const { subject } = input;
  const subjectPart = partOfDay(subject.startsAt, input.timeZone);

  const matched: WorthALookDeparture[] = [];
  for (const candidate of input.candidates) {
    if (candidate.tripId === subject.tripId) continue;
    if (!asksNoMoreThan(candidate.requirement, subject.requirement)) continue;
    // A fun dive asks a card even where the site is unrated.
    if (subject.opensToUncertified && candidate.courseId !== subject.courseId) continue;
    // The late-arrival buffer applies: a boat forty minutes late is usually still at the dock.
    if (hasSailed(candidate.startsAt, now)) continue;
    // Two absences are not a match.
    const reason: WorthALookReason | null =
      subject.courseId && candidate.courseId === subject.courseId
        ? "same_course"
        : subject.diveSiteId && candidate.diveSiteId === subject.diveSiteId
          ? "same_site"
          : isGentler(subject.difficultyLevel, candidate.difficultyLevel)
            ? "gentler"
            : partOfDay(candidate.startsAt, input.timeZone) === subjectPart
              ? "same_time_of_day"
              : subject.seatsOpen <= TIGHT_SEATS && candidate.seatsOpen > subject.seatsOpen
                ? "more_room"
                : null;
    if (!reason) continue;
    matched.push({
      tripId: candidate.tripId,
      title: candidate.title,
      startsAt: candidate.startsAt,
      seatsOpen: candidate.seatsOpen,
      reason,
      partOfDay: partOfDay(candidate.startsAt, input.timeZone),
      sameDay: sameDayRelation(subject.startsAt, candidate.startsAt, input.timeZone),
    });
  }

  // Total: reason, then soonest, then id.
  matched.sort(
    (a, b) =>
      REASON_RANK.indexOf(a.reason) - REASON_RANK.indexOf(b.reason) ||
      a.startsAt.getTime() - b.startsAt.getTime() ||
      a.tripId.localeCompare(b.tripId),
  );

  const chosen: WorthALookDeparture[] = [];
  const spoken = new Set<WorthALookReason>();
  for (const row of matched) {
    if (chosen.length >= limit) break;
    if (spoken.has(row.reason)) continue;
    spoken.add(row.reason);
    chosen.push(row);
  }
  return chosen;
}
