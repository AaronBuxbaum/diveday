import type { SiteBriefing } from "@/components/SiteBriefing";
import { GroupLabel } from "@/components/ui/group-label";
import {
  LedgerRow,
  ledgerKindColumnClass,
  ledgerRowBoxClass,
  ledgerRowOpenBoxClass,
} from "@/components/ui/ledger";
import type { SiteReview } from "@/features/after-the-dive/reviews";
import { dayProfileRows } from "@/features/trips/day-profile";
import { marineLifeCard } from "@/i18n/marine-life-labels";
import { type DiverTranslator, diverTranslator } from "@/i18n/messages";
import { includedGearList, includesScubaUnitOnly } from "@/i18n/packing-labels";
import { courseDepthFormat, diveSiteDepthText } from "@/i18n/unit-labels";
import type { RentableItemKind } from "@/lib/gear/rentals";
import { publicDiveSitePath } from "@/lib/public-site/public-routes";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { type DiveMode, type DockDayRhythm, dockDayTimeline } from "@/lib/sites/diver-planning";
import { isMarineLifeSlug } from "@/lib/sites/marine-life-catalog";
import type { SiteSightings } from "@/lib/sites/sightings";
import { nowDate } from "@/lib/time/clock";
import { formatShortDate, formatTime } from "@/lib/time/format";
import type { CoursePersonalGear } from "@/lib/training/course-personal-gear";
import {
  type CourseScheduleDay,
  courseDaysForMeetings,
  formatScheduleDayTime,
  resolveCourseDepths,
} from "@/lib/training/courses";
import { serviceWindowCoversInstant, serviceWindowFrom } from "@/lib/trips/service-window";
import type { DiveBriefing, Shop, Trip } from "./types";

/**
 * What the departure's own row and the shop's rhythm say about the shape of the day — the inputs
 * "The day" needs beyond the dives themselves.
 */
export type DayProfileFacts = {
  /** The shop's published rhythm; a `shops` row satisfies it. */
  rhythm: DockDayRhythm;
  depthUnit: DepthUnit;
  diveMode: DiveMode;
  /** How many days the departure meets on (`trip_schedule_days`). */
  dayCount: number;
  /**
   * The one boat day this departure is, for the rhythm line: "At the dock 6:30 AM · back about
   * 10:30 AM".
   */
  day?: { startsAt: Date; endsAt: Date; plannedDives: number };
  /** The reader's depth unit, added after the shop's when it differs. */
  readerDepthUnit?: DepthUnit | null;
  /** A course session's course: its own day list and whether its gear comes with it. */
  course?: CourseFacts | null;
};

type CourseFacts = {
  scheduleDays: CourseScheduleDay[];
  includedRentalKinds: readonly RentableItemKind[];
  includedPersonalGear?: readonly CoursePersonalGear[];
};

type ProfileShop = Pick<Shop, keyof DockDayRhythm | "depthUnit">;
type ProfileTrip = Pick<Trip, "diveMode" | "course" | "startsAt" | "endsAt" | "plannedDives">;

/** The facts "The day" reads off the shop and the departure. */
export function dayProfileFacts(
  shop: ProfileShop,
  trip: ProfileTrip,
  dayCount: number,
  readerDepthUnit: DepthUnit | null,
): DayProfileFacts {
  return {
    rhythm: shop,
    depthUnit: shop.depthUnit,
    diveMode: trip.diveMode,
    dayCount,
    readerDepthUnit,
    course: trip.course,
    day:
      trip.course || dayCount > 1
        ? undefined
        : { startsAt: trip.startsAt, endsAt: trip.endsAt, plannedDives: trip.plannedDives },
  };
}

/**
 * What a course session's "The day" says of the course itself: the course's own day list, the "Your
 * afternoon" its page shows, and whether its gear comes with it.
 */
export type CourseDayPlan = {
  days: CourseScheduleDay[];
  /** The rental kinds the course fee includes; empty says nothing of gear. */
  includedRentalKinds: readonly RentableItemKind[];
  includedPersonalGear?: readonly CoursePersonalGear[];
};

export function courseDayPlan(
  course: CourseFacts | null | undefined,
  t: DiverTranslator,
  depthUnit: DepthUnit,
  meetingDays: number,
): CourseDayPlan | undefined {
  if (!course) return undefined;
  const sessionDays = courseDaysForMeetings(course.scheduleDays, meetingDays);
  if (
    sessionDays.length === 0 &&
    course.includedRentalKinds.length === 0 &&
    !course.includedPersonalGear?.length
  )
    return undefined;
  const format = courseDepthFormat(t, depthUnit);
  return {
    days: sessionDays.map((day) => ({
      ...day,
      title: resolveCourseDepths(day.title, format),
      items: day.items.map((item) => resolveCourseDepths(item, format)),
    })),
    includedRentalKinds: course.includedRentalKinds,
    includedPersonalGear: course.includedPersonalGear ?? [],
  };
}

export function CoursePlan({
  plan,
  t,
  locale,
  showIncludedGear = true,
}: {
  showIncludedGear?: boolean;
  plan: CourseDayPlan;
  t: DiverTranslator;
  locale: string;
}) {
  return (
    <div data-testid="trip-course-plan" className="mt-2 space-y-3">
      {plan.days.map((day) => {
        const time = formatScheduleDayTime(day, locale);
        return (
          <div key={day.title}>
            <p className="flex flex-wrap items-baseline justify-between gap-x-3 text-sm font-medium">
              <span>{day.title}</span>
              {time ? <span className="font-normal text-muted tabular-nums">{time}</span> : null}
            </p>
            {day.meetingPlace ? (
              <p className="mt-1 text-sm font-medium">{day.meetingPlace}</p>
            ) : null}
            {day.items.length > 0 ? (
              <ul className="mt-1 grid gap-1 text-sm text-muted">
                {day.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
      {showIncludedGear &&
      (plan.includedRentalKinds.length > 0 || (plan.includedPersonalGear?.length ?? 0) > 0) ? (
        <p className="text-sm">
          {includesScubaUnitOnly(plan.includedRentalKinds, plan.includedPersonalGear)
            ? t("trip.courseGearIncluded")
            : t("trip.courseGearIncludedKinds", {
                items: includedGearList(
                  plan.includedRentalKinds,
                  (key) => t(key),
                  locale,
                  plan.includedPersonalGear,
                ),
              })}
        </p>
      ) : null}
    </div>
  );
}

/**
 * "At the dock 6:30 AM · back about 10:30 AM": the first and last beats of the same
 * `dockDayTimeline` `/ready`'s "Your dock-day rhythm" lays out, so the page a first boat diver
 * reads before paying and the page they keep after agree to the minute.
 */
export function dayRhythmLine(
  facts: DayProfileFacts,
  briefings: readonly DiveBriefing[],
  t: DiverTranslator,
  locale: string,
  timeZone: string,
): string | null {
  const day = facts.day;
  if (!day) return null;
  const beats = dockDayTimeline({
    startsAt: day.startsAt,
    rhythm: facts.rhythm,
    endsAt: day.endsAt,
    plannedDives: day.plannedDives,
    siteBottomTimes: briefings.map(({ diveSite }) => diveSite?.expectedBottomTimeMinutes),
    legTravelTimes: briefings.map(({ dive }) => dive.travelMinutes),
    diveMode: facts.diveMode,
  });
  const first = beats[0];
  const back = beats.find((beat) => beat.step === "return");
  if (!first || !back) return null;
  // A shore or pool day has no dock: the first beat is where the group meets.
  return t(facts.diveMode === "boat" ? "trip.dayRhythmLine" : "trip.dayRhythmMeetLine", {
    dock: formatTime(first.at, locale, timeZone),
    back: formatTime(back.at, locale, timeZone),
  });
}

/** **"Seen here in the last 30 days"**: the crew's own log, under the site it is about. */
function SiteSeen({
  seen,
  t,
  locale,
  timeZone,
  className,
}: {
  seen: SiteSightings;
  t: DiverTranslator;
  locale: string;
  /** The shop's own zone: "last seen" is a date, and a date names its zone. */
  timeZone: string;
  className?: string;
}) {
  // A slug the catalog has since retired has no words, and a line of raw slug
  // is worse than one line fewer — the same rule `fieldGuideCards` follows.
  const lines = seen.species.flatMap((tally) => {
    const name =
      tally.customName ??
      (isMarineLifeSlug(tally.speciesSlug) ? marineLifeCard(tally.speciesSlug, t).name : null);
    if (!name) return [];
    return [
      {
        slug: tally.speciesSlug,
        line: t("trip.seen.line", {
          species: name,
          seen: tally.dives,
          dives: seen.dives,
        }),
        lastSeen: t("trip.seen.lastSeen", {
          date: formatShortDate(tally.lastSeenAt, locale, timeZone),
        }),
      },
    ];
  });
  if (lines.length === 0) return null;
  return (
    <div className={className}>
      <p className="text-sm font-medium">{t("trip.seen.heading")}</p>
      <ul className="mt-1 space-y-1">
        {lines.map((line) => (
          <li key={line.slug} className="break-words text-sm leading-relaxed">
            <span className="block">{line.line}</span>
            <span className="block text-muted max-sm:hidden">{line.lastSeen}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Durations, never a clock: how long a dive runs and the boat sits between
 * two are facts about the day; its hours belong to the booked diver's thread.
 */
function dayMinutes(profile: DayProfileFacts | undefined, briefings: readonly DiveBriefing[]) {
  const rows = profile
    ? dayProfileRows({
        dives: briefings.map(({ dive, diveSite }) => ({
          number: dive.diveNumber,
          siteMaxDepthMeters: diveSite?.maxDepthMeters ?? null,
          siteBottomTimeMinutes: diveSite?.expectedBottomTimeMinutes ?? null,
          travelMinutes: dive.travelMinutes,
        })),
        rhythm: profile.rhythm,
        diveMode: profile.diveMode,
        dayCount: profile.dayCount,
      })
    : [];
  const bottomTimes = new Map(
    rows.flatMap((row) => (row.kind === "dive" ? [[row.number, row.bottomTimeMinutes]] : [])),
  );
  const intervals = new Map(
    rows.flatMap((row) =>
      row.kind === "surfaceInterval" ? [[row.afterDiveNumber, row.minutes]] : [],
    ),
  );
  return { bottomTimes, intervals };
}

// One beat per *site*, not per tank, resolved before the render because the
// caption below the list needs to know whether any beat rendered.
function sightingsByDive(
  briefings: readonly DiveBriefing[],
  sightings: ReadonlyMap<string, SiteSightings> | undefined,
) {
  const seenShown = new Set<string>();
  const seenByDive = new Map<string, SiteSightings>();
  for (const { dive, diveSite } of briefings) {
    if (!diveSite || seenShown.has(diveSite.id)) continue;
    const found = sightings?.get(diveSite.id);
    if (!found) continue;
    seenShown.add(diveSite.id);
    seenByDive.set(dive.id, found);
  }
  return seenByDive;
}

function SiteReviews({
  reviews,
  t,
  locale,
  timeZone,
}: {
  reviews: readonly SiteReview[];
  t: DiverTranslator;
  locale: string;
  timeZone: string;
}) {
  return (
    <div data-testid="trip-site-reviews" className="mt-6">
      <p className="text-sm font-medium">{t("trip.siteReviews.heading")}</p>
      <ul className="mt-2 space-y-3">
        {reviews.map((review) => (
          <li key={review.id}>
            <figure>
              <blockquote className="line-clamp-4 text-sm leading-relaxed text-pretty">
                {t("trip.siteReviews.quote", { words: review.comment })}
              </blockquote>
              <figcaption className="mt-1 text-sm text-muted">
                {t("trip.siteReviews.byline", {
                  name: review.reviewer,
                  date: formatShortDate(review.divedAt, locale, timeZone),
                })}
              </figcaption>
            </figure>
          </li>
        ))}
      </ul>
    </div>
  );
}

function DayDive({
  briefing: { dive, diveSite },
  shop,
  readerDepthUnit,
  bottomTime,
  interval,
  seen,
  closed,
  t,
  locale,
}: {
  briefing: DiveBriefing;
  shop: Pick<Shop, "slug" | "timezone" | "depthUnit">;
  readerDepthUnit: DepthUnit | null;
  bottomTime: number | null;
  interval: number | null;
  seen: SiteSightings | null;
  /** Whether the run closes on a rule of its own. */
  closed: boolean;
  t: DiverTranslator;
  locale: string;
}) {
  const handSetBox = closed ? ledgerRowBoxClass : ledgerRowOpenBoxClass;
  // The recorded range in the shop's unit ("18–40 m"), or just the site's maximum; the
  // shop's own note stands in only where no depth is recorded.
  const depth = diveSite ? diveSiteDepthText(t, diveSite, shop.depthUnit, readerDepthUnit) : null;
  // **The row is the door to the site's own page**: `/s/<shop>/sites/<site>` holds
  // everything the shop wrote about the place, and this run is the one beat that names
  // every site of the day.
  const siteDoor =
    diveSite &&
    !serviceWindowCoversInstant(
      serviceWindowFrom(diveSite.closedFrom, diveSite.closedUntil, null),
      nowDate(),
      shop.timezone,
    )
      ? { href: publicDiveSitePath(shop.slug, diveSite.slug), linkLabel: diveSite.name }
      : {};
  const lead = dive.title ?? diveSite?.name ?? t("trip.siteToBeConfirmed");
  return (
    <>
      <LedgerRow
        closed={closed}
        kind={{ word: t("trip.diveNumber", { number: dive.diveNumber }), tone: "neutral" }}
        trailing={depth ? <span className="text-sm text-muted tabular-nums">{depth}</span> : null}
        {...siteDoor}
      >
        <span className="block text-sm font-medium">{lead}</span>
        {dive.title && diveSite?.name && dive.title !== diveSite.name ? (
          <span className="block text-sm text-muted">{diveSite.name}</span>
        ) : null}
        {dive.title && !diveSite ? (
          <span className="block text-sm text-muted">{t("trip.siteToBeConfirmed")}</span>
        ) : null}
        {bottomTime ? (
          <span className="block text-sm text-muted tabular-nums">
            {t("trip.dayProfile.bottomTime", { minutes: bottomTime })}
          </span>
        ) : null}
      </LedgerRow>
      {seen ? (
        <li className={`flex gap-3 py-2 ${handSetBox}`}>
          <span className={`${ledgerKindColumnClass} shrink-0`} />
          <SiteSeen
            seen={seen}
            t={t}
            locale={locale}
            timeZone={shop.timezone}
            className="min-w-0 flex-1"
          />
        </li>
      ) : null}
      {interval ? (
        <li className={`flex items-center gap-3 py-2 ${handSetBox}`}>
          <span className={`${ledgerKindColumnClass} shrink-0`} />
          <span className="text-sm text-muted tabular-nums">
            {t("trip.dayProfile.surfaceInterval", { minutes: interval })}
          </span>
        </li>
      ) : null}
    </>
  );
}

/**
 * **"The day" and "Look for": the pitch, in two ledger beats.** ADR 20260827-the-divers-thread,
 * decision 2: the content that answers "is this my day?" leads, and the form closes.
 */
export function TripDayPlan({
  briefings,
  shop,
  locale,
  profile,
  sightings,
  nextOpensOnRule = false,
  siteReviews,
  content = "full",
  showIncludedGear = true,
}: {
  briefings: DiveBriefing[];
  /** The shop, for its zone and for its own slug, which is half of every site page's URL. */
  shop: Pick<Shop, "slug" | "timezone" | "name" | "depthUnit">;
  /** The negotiated request locale, not the shop's stored default. */
  locale: string;
  /** The shop's rhythm and unit, when the caller has them. */
  profile?: DayProfileFacts;
  /** What each of the day's sites has shown lately, keyed by site id (`siteSightings`). */
  sightings?: ReadonlyMap<string, SiteSightings>;
  /**
   * Whether the block under this section opens on a rule of its own — the public trip's pitch when
   * it opens on its door (`pitchOpensOnDoor`).
   */
  nextOpensOnRule?: boolean;
  /** Published reviews from departures to the day's sites (`listSiteReviews`), at most two. */
  siteReviews?: readonly SiteReview[];
  /** Keep the public itinerary compact; its site reports follow booking. Embeds retain the full plan. */
  content?: "full" | "itinerary" | "reports";
  /** Booking facts own inclusions while they are shown beside this itinerary. */
  showIncludedGear?: boolean;
}) {
  const t = diverTranslator(locale);
  const course = profile
    ? courseDayPlan(profile.course, t, profile.depthUnit, profile.dayCount)
    : undefined;
  if (briefings.length === 0 && !course) return null;
  const rhythm = profile ? dayRhythmLine(profile, briefings, t, locale, shop.timezone) : null;
  const rhythmLine = rhythm ? (
    <p data-testid="trip-day-rhythm" className="mt-2 text-sm font-medium">
      {rhythm}
    </p>
  ) : null;
  const coursePlan = course ? (
    <CoursePlan plan={course} t={t} locale={locale} showIncludedGear={showIncludedGear} />
  ) : null;
  if (course && course.days.length > 1 && content !== "reports") {
    return (
      <section>
        <GroupLabel as="h2">{t("trip.coursePlanHeading")}</GroupLabel>
        {coursePlan}
      </section>
    );
  }
  const { bottomTimes, intervals } = dayMinutes(profile, briefings);
  const seenByDive = sightingsByDive(briefings, sightings);
  // A day where nothing is decided yet says so once (principle 9); the count survives.
  if (briefings.every(({ dive, diveSite }) => !dive.title && !diveSite)) {
    if (content === "reports") return null;
    return (
      <section>
        <GroupLabel as="h2">{t("trip.theDay")}</GroupLabel>
        {rhythmLine}
        {coursePlan}
        {briefings.length > 0 ? (
          <p className="mt-2 text-sm text-muted">
            {t("trip.sitesToBeConfirmed", { count: briefings.length })}
          </p>
        ) : null}
      </section>
    );
  }
  // **The run closes itself unless a rule follows it directly**: with a pitch opening on its door,
  // a closing rule would double the door's own hairline.
  const reviews = siteReviews ?? [];
  const reviewBlock =
    content === "itinerary" || reviews.length === 0 ? null : (
      <SiteReviews reviews={reviews} t={t} locale={locale} timeZone={shop.timezone} />
    );
  if (content === "reports") {
    if (seenByDive.size === 0 && !reviewBlock) return null;
    return (
      <div className="space-y-6">
        {briefings.map(({ dive, diveSite }) => {
          const seen = seenByDive.get(dive.id);
          return seen ? (
            <div key={dive.id}>
              <p className="mb-2 text-sm font-medium">{diveSite?.name}</p>
              <SiteSeen seen={seen} t={t} locale={locale} timeZone={shop.timezone} />
            </div>
          ) : null;
        })}
        {reviewBlock}
      </div>
    );
  }
  const runCloses = !nextOpensOnRule || reviewBlock !== null;
  return (
    <section>
      <GroupLabel as="h2">{t("trip.theDay")}</GroupLabel>
      {rhythmLine}
      {coursePlan}
      <ul className="mt-2">
        {briefings.map((briefing) => (
          <DayDive
            key={briefing.dive.id}
            briefing={briefing}
            shop={shop}
            readerDepthUnit={profile?.readerDepthUnit ?? null}
            bottomTime={bottomTimes.get(briefing.dive.diveNumber) ?? null}
            interval={intervals.get(briefing.dive.diveNumber) ?? null}
            seen={content === "itinerary" ? null : (seenByDive.get(briefing.dive.id) ?? null)}
            closed={runCloses}
            t={t}
            locale={locale}
          />
        ))}
      </ul>
      {reviewBlock}
    </section>
  );
}

/**
 * **The day's cover photo**: the first photo the shop uploaded for the first of the day's sites
 * that has one.
 */
export function dayCoverPhoto(briefings: readonly SiteBriefing[]): string | null {
  for (const { diveSite } of briefings) {
    const first = diveSite?.imageUrls?.[0];
    if (first) return first;
  }
  return null;
}
