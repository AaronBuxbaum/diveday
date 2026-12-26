import { NO_SUPERVISION } from "@/db/training/course-crew-counts";
import { DEFAULT_DIVERS_PER_DIVEMASTER } from "@/features/crew-and-boats/divemaster-ratio";
import { crewGapFor } from "@/features/crew-and-boats/staffing-week";
import { urgencyFor } from "@/features/day/today-urgency";
import {
  crewBelowTargetDetailText,
  instructorMissingDetailText,
  openCrewActionText,
  overRatioDetailText,
  overRatioIntroDetailText,
  ratingLapsedDetailText,
  ratingUnverifiedDetailText,
  uncrewedCourseDetailText,
  uncrewedDepartureDetailText,
} from "@/i18n/today-labels";
import type { InWaterCrewCount } from "@/lib/crew-and-boats/crew-roles";
import { courseSession } from "@/lib/training/course-ratios";
import type { TodayAction } from "./today";
import type { TodayRowsContext } from "./today-rows-context";

type WindowTrip = TodayRowsContext["inWindow"][number];

/** A departure's crew rows off the one course-crew-gap computation the trip page and staffing list read, naming a lapse when it opened the gap. */
export function pushCrewGapRows(
  actions: TodayAction[],
  ctx: TodayRowsContext,
  {
    trip,
    when,
    departure,
    tripHref,
  }: {
    trip: WindowTrip;
    when: string;
    departure: { tripId: string; label: string };
    tripHref: string;
  },
): void {
  const { t, now, locale, diversPerDivemaster } = ctx;
  const { courseCrewCounts } = ctx.wave;
  // One decision shared with the staffing week (`crewGapFor`), so Today and staffing cannot disagree. A self-guided departure raises no row.
  const counts = courseCrewCounts.get(trip.id) ?? NO_SUPERVISION;
  const decide = (claim: InWaterCrewCount) =>
    crewGapFor({
      course: courseSession(trip.course, trip.diveMode),
      counts: claim,
      booked: trip.rosterSize,
      bookedDivers: trip.rosterDivers,
      diversPerDivemaster,
      selfGuided: trip.selfGuided,
    });
  const gap = decide(counts);
  if (gap.code === null) return;
  const { courseGap: crewGap, ratioGap, uncrewed } = gap;
  // A row carries the lapse only when the roster's claim would not have raised it. Never a refusal: the booking gate reads the roster (H-20260825-staff-credentials-renewal-clock).
  const roster = decide(counts.roster);
  const rosterCrewGap = roster.courseGap;
  const rosterRatioGap = roster.ratioGap;
  const rosterUncrewed = roster.uncrewed;
  const lapseNote =
    [
      counts.lapsed.length > 0 ? ratingLapsedDetailText(t, locale, counts.lapsed) : null,
      counts.unverified?.length ? ratingUnverifiedDetailText(t, locale, counts.unverified) : null,
    ]
      .filter(Boolean)
      .join(" ") || null;
  const explainedIf = (opened: boolean, detail: string) =>
    opened && lapseNote ? `${detail} ${lapseNote}` : detail;
  // Who lost the instructor rung — the only people who can be why a session
  // reads as having no instructor.
  const lostInstructor = counts.lapsed.filter((member) => member.lost === "instructor");
  const unverifiedInstructor = (counts.unverified ?? []).filter(
    (member) => member.lost === "instructor",
  );
  if (crewGap.code !== "none" && !uncrewed) {
    const opened = rosterCrewGap.code !== crewGap.code || rosterUncrewed;
    actions.push({
      id: `instructor:${trip.id}`,
      kind: "instructor_missing",
      urgency: urgencyFor(trip.startsAt, now),
      subject: trip.title,
      context: when,
      departure,
      aboutDeparture: true,
      detail:
        crewGap.code === "over_ratio"
          ? // An intro session's cap is PADI's Discover Scuba figure (2 per
            // instructor in open water, 4 in a pool, HD-6) and an assistant does not raise
            // it, so the entry-level wording — which cites the Open Water
            // 8-plus-2 and tells staff to add an assistant — would both
            // misquote a standard and prescribe a fix that changes nothing.
            // Each rule gets its own sentence.
            explainedIf(
              opened,
              crewGap.ratio === "intro"
                ? overRatioIntroDetailText(t, crewGap)
                : overRatioDetailText(t, crewGap.booked, crewGap.capacity),
            )
          : // "No instructor assigned" is false beside a lapsed instructor's
            // name, so when one lost the rung the lapse is the whole
            // sentence. When nobody did, the session has no instructor
            // rostered at all, and that is what it says.
            opened && lostInstructor.length > 0
            ? ratingLapsedDetailText(t, locale, lostInstructor)
            : opened && unverifiedInstructor.length > 0
              ? ratingUnverifiedDetailText(t, locale, unverifiedInstructor)
              : instructorMissingDetailText(t),
      actionLabel: openCrewActionText(t),
      // The fix for either gap lives in the crew editor.
      href: `${tripHref}?view=edit#crew`,
      dueAt: trip.startsAt,
    });
  }

  // The shop's own target, every dive, reusing `counts` (`countInWaterCrew`). Informs only.
  // Suppressed when the instructor gap is above, which states the same shortfall more precisely; the zero-crew row is not suppressed.
  if (ratioGap.code === "under_target" && (uncrewed || crewGap.code === "none")) {
    // Zero crew and one-short are different severities: own kinds and ranks (`KIND_SEVERITY`).
    if (ratioGap.divemasterCount === 0) {
      // Read off `crewGap`, not `trip.course`, so the two cannot disagree; only an instructor closes a course gap.
      const course = crewGap.code === "no_instructor";
      actions.push({
        id: `uncrewed:${trip.id}`,
        kind: course ? "uncrewed_course" : "uncrewed_departure",
        ...(!rosterUncrewed && counts.unverified?.length
          ? { kindLabelKey: "today.actionKind.crewRatingUnverified" as const }
          : {}),
        urgency: urgencyFor(trip.startsAt, now),
        subject: trip.title,
        context: when,
        departure,
        aboutDeparture: true,
        detail:
          !rosterUncrewed && counts.unverified?.length && lapseNote
            ? lapseNote
            : explainedIf(
                !rosterUncrewed,
                course
                  ? uncrewedCourseDetailText(t, ratioGap.divers)
                  : uncrewedDepartureDetailText(t, ratioGap.divers),
              ),
        actionLabel: openCrewActionText(t),
        href: `${tripHref}?view=edit#crew`,
        dueAt: trip.startsAt,
      });
    } else {
      actions.push({
        id: `crew-target:${trip.id}`,
        kind: "crew_below_target",
        urgency: urgencyFor(trip.startsAt, now),
        subject: trip.title,
        context: when,
        departure,
        aboutDeparture: true,
        detail: explainedIf(
          rosterRatioGap.code === "none",
          crewBelowTargetDetailText(
            t,
            ratioGap.divers,
            ratioGap.divemasterCount,
            // Never null here: a null target reports no gap at all.
            diversPerDivemaster ?? DEFAULT_DIVERS_PER_DIVEMASTER,
          ),
        ),
        actionLabel: openCrewActionText(t),
        href: `${tripHref}?view=edit#crew`,
        dueAt: trip.startsAt,
      });
    }
  }
}
