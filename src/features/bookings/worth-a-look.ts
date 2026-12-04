import type { SiteCertRequirement } from "@/lib/boarding/readiness";
import type { DiveSiteDifficulty } from "@/lib/sites/dive-site-difficulty";
import { nowDate } from "@/lib/time/clock";
import { utcToWallTime } from "@/lib/time/zoned";
import { hasSailed } from "@/lib/trips/trips";
import { requirementWithin } from "@/lib/waivers/requirement";

/**
 * **The right departure, not just the next open seat** (ADR
 * 20260904-reef-all-the-way-down, D01/#1161).
 *
 * `similarDepartures` beside this file answers the *full* boat: "you cannot
 * have this one, here are two you can". This answers the boat a diver can
 * still get on and may be reading with a doubt — a Saturday that is deeper
 * than they wanted, an afternoon when they are up early anyway, a boat with
 * one seat left when they are two.
 *
 * **Guidance, never an eligibility decision** — #1161's boundary, and the
 * reason there is no `harder` and no `deeper` code below. Every reason this
 * returns points at a departure that asks *less* of a diver than the one they
 * are reading, or at the same thing on another day. A comparator that could
 * also say "this one is more your level" is one triage note away from becoming
 * the gate the issue forbids, and admission stays where it is
 * (`src/lib/bookings/trip-admission.ts`) and readiness stays where it is
 * (`src/lib/boarding/readiness.ts`).
 *
 * **Every reason is a visible fact.** The course, the site, the shop's own
 * difficulty rating, the hour on the clock and the seat count are all printed
 * on the departures themselves; nothing here infers anything about the reader,
 * who on this page is anonymous.
 *
 * Pure and framework-free: candidates arrive from
 * `pagedUpcomingTripsWithCounts`, which already filters to public departures
 * with a seat left, and the words live in the diver bundle.
 *
 * D02's shop-authored experience tags (#1162) are not in the schema yet; when
 * 16f adds them they earn a `same_experience` reason above `same_course`. No
 * unused parameter is carried for them today.
 */
export type WorthALookReason =
  | "same_course"
  | "same_site"
  | "gentler"
  | "same_time_of_day"
  | "more_room";

/** The order a reason is preferred in when one candidate could carry several. */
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
  /**
   * Which part of the shop's own day this departure leaves in. Carried on the
   * row rather than re-derived by the surface, so "also a morning boat" and the
   * `same_time_of_day` reason can never disagree about where noon is.
   */
  partOfDay: PartOfDay;
  /**
   * Whether this departure leaves earlier or later on the same day, in the shop's zone, than the
   * one being read; null when it leaves on another day. "The same site, another day" is wrong
   * for a second boat to the reef the same morning (#4390).
   */
  sameDay: "earlier" | "later" | null;
};

/** The departure the diver is reading. */
export type WorthALookSubject = {
  tripId: string;
  courseId: string | null;
  diveSiteId: string | null;
  /** The shop's own rating of the site this departure dives, or null when it has not said. */
  difficultyLevel: DiveSiteDifficulty | null;
  startsAt: Date;
  seatsOpen: number;
  /**
   * What the departure asks of anybody (its own gate folded with its sites'),
   * or null when it asks nothing. A suggestion may never ask more than the
   * departure being read (fourth UX review, item 10).
   */
  requirement?: SiteCertRequirement | null;
  /**
   * A session of a course that admits the uncertified (Discover Scuba, Open
   * Water: the course asks no card). Its reader may hold none, and a
   * departure that is not this course asks at least a card whatever its sites
   * say, so only another session of the same course is offered.
   */
  opensToUncertified?: boolean;
};

/** One departure that might do instead, as the schedule reader already returns it. */
export type WorthALookCandidate = WorthALookSubject & { title: string };

/** Which part of the shop's own day a departure leaves in. */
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

/**
 * **Asks no more than the boat being read** (fourth UX review, item 10): no
 * higher rung on the ladder, no nitrox the read boat does not ask, no
 * specialty it does not ask. A reader of an Open Water boat, or a first-timer
 * reading a Discover Scuba session, is never pointed at a boat that would
 * refuse them at the dock. Guidance only, like the rest of this module:
 * admission still decides at booking (`src/lib/bookings/trip-admission.ts`).
 */
export function asksNoMoreThan(
  candidate: SiteCertRequirement | null | undefined,
  ceiling: SiteCertRequirement | null | undefined,
): boolean {
  return requirementWithin(candidate, ceiling);
}

/**
 * The shop rates the candidate's site for beginners and the subject's for
 * anybody else. Only ever this direction: there is no code for the reverse, and
 * a site the shop has not rated is never guessed at.
 */
function isGentler(
  subject: DiveSiteDifficulty | null,
  candidate: DiveSiteDifficulty | null,
): boolean {
  return candidate === "beginner" && (subject === "intermediate" || subject === "advanced");
}

/**
 * A departure only offers "more room" to a diver who is nearly out of it. Two
 * seats left is where a pair starts doing arithmetic; above that the count is a
 * fact the page already prints and not a reason to look elsewhere.
 */
const TIGHT_SEATS = 2;

/**
 * At most `limit` other departures worth a look, **each carrying a different
 * reason**, soonest first.
 *
 * One row per reason is the rule that keeps this from reading as a list: two
 * rows both saying "the same site, another day" are one suggestion printed
 * twice, and the second one costs the reader a line to discover that.
 *
 * Two is the default for the same reason `similarDepartures` gives — one reads
 * as the shop's only answer, three is a list to work through on a page whose
 * job at that moment is the form below it.
 */
export function worthALook(input: {
  subject: WorthALookSubject;
  candidates: readonly WorthALookCandidate[];
  /** The shop's own zone: "also a morning boat" is a claim about the shop's clock. */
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
    // The boat they are already reading is not an alternative to itself.
    if (candidate.tripId === subject.tripId) continue;
    // Never a boat that asks more than this one (fourth UX review, item 10).
    if (!asksNoMoreThan(candidate.requirement, subject.requirement)) continue;
    // A first-timer's course session is only ever offered its own course: a
    // fun dive asks a card even where the shop never rated the site.
    if (subject.opensToUncertified && candidate.courseId !== subject.courseId) continue;
    // A departure that has already left is not worth a look, and the standing
    // late-arrival buffer applies here as everywhere: a boat scheduled forty
    // minutes ago is still at the dock more often than not.
    if (hasSailed(candidate.startsAt, now)) continue;
    // A null on either side is "this departure names no course" / "names no
    // site", and two absences are not a match.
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

  // Total rather than merely usually-stable: strongest reason, then soonest,
  // then by id, so two departures at the same minute never swap between
  // renders of the same page.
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
