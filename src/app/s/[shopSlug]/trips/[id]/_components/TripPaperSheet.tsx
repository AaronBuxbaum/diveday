import type { ReactNode } from "react";
import { formatPaperDateTime } from "@/app/shop/[shopSlug]/trips/[id]/_components/DeparturePaperIdentity";
import { withLocalizedTemplateCopy } from "@/features/training/course-template-localization";
import type { DiverTranslator } from "@/i18n/messages";
import { courseDepthFormat, diveSiteDepthText } from "@/i18n/unit-labels";
import { toShopCurrency } from "@/lib/money/money";
import { publicTripPath } from "@/lib/public-site/public-routes";
import {
  formatDateTimeTz,
  formatDateWithYear,
  formatMoneyScanned,
  formatTimeRangeTz,
} from "@/lib/time/format";
import { perDiverBookingPriceCents, resolveCourseContentDepths } from "@/lib/training/courses";
import type { MinimumSeatsState } from "@/lib/trips/minimum-seats";
import { PublicPaperSheet, PaperRule as Rule } from "../../../_components/PublicPaperSheet";
import { CourseAdmission } from "../../../courses/[slug]/_components/CourseHero";
import { CoursePlan, courseDayPlan, type DayProfileFacts, dayRhythmLine } from "./TripDayPlan";
import { otherSeatPriceLines, perDiverWords } from "./TripHeader";
import { TripTerms } from "./TripTerms";
import type { DiveBriefing, Shop, Trip, TripMeetingDay } from "./types";

function PaperDates({
  trip,
  meetingDays,
  locale,
  zone,
  t,
}: {
  trip: Trip;
  meetingDays: readonly TripMeetingDay[];
  locale: string;
  zone: string;
  t: DiverTranslator;
}) {
  return meetingDays.length > 1 ? (
    <ol className="mt-1 text-base">
      {meetingDays.map((day) => (
        <li key={day.id}>
          {t("trip.meetingDayLabel", {
            number: day.dayNumber,
            date: formatDateWithYear(day.startsAt, locale, zone),
            timeRange: formatTimeRangeTz(day.startsAt, day.endsAt, locale, zone),
          })}
        </li>
      ))}
    </ol>
  ) : (
    <p className="mt-1 text-base">
      {formatDateWithYear(trip.startsAt, locale, zone)} ·{" "}
      {formatTimeRangeTz(trip.startsAt, trip.endsAt, locale, zone)}
    </p>
  );
}

/** Sailed, full, on a hold or short of its head count. A boat that sailed says so and nothing live. */
function PaperStanding({
  status,
  conditionsHold,
  minimumSeats,
  locale,
  zone,
  t,
}: {
  status: "sailed" | "full" | null;
  conditionsHold: boolean;
  minimumSeats: MinimumSeatsState;
  locale: string;
  zone: string;
  t: DiverTranslator;
}) {
  const sailed = status === "sailed";
  const hold = conditionsHold && !sailed;
  const short = minimumSeats.kind === "short" || minimumSeats.kind === "due" ? minimumSeats : null;
  if (!status && !hold && !short) return null;
  return (
    <Rule>
      {status ? (
        <p className="font-semibold">
          {t(sailed ? "booking.sailedHeading" : "booking.fullHeading")}
        </p>
      ) : null}
      {hold ? (
        <>
          <p className="font-semibold">{t("trip.conditionsHoldHeading")}</p>
          <p className="text-sm">{t("trip.conditionsHoldBody")}</p>
        </>
      ) : null}
      {short ? (
        <p className="text-sm">
          {t("trip.minimumSeatsNotice", {
            minimum: short.minimum,
            deadline: formatDateTimeTz(short.decidesAt, locale, zone),
          })}
        </p>
      ) : null}
    </Rule>
  );
}

function PaperDay({
  shop,
  briefings,
  profile,
  locale,
  t,
}: {
  shop: Shop;
  briefings: readonly DiveBriefing[];
  profile: DayProfileFacts;
  locale: string;
  t: DiverTranslator;
}) {
  const coursePlan = courseDayPlan(profile.course, t, profile.depthUnit, profile.dayCount);
  const rhythm = dayRhythmLine(profile, briefings, t, locale, shop.timezone);
  if (briefings.length === 0 && !coursePlan) return null;
  return (
    <Rule>
      <h2 className="font-semibold">{t("trip.theDay")}</h2>
      {rhythm ? <p className="mt-1 text-sm">{rhythm}</p> : null}
      {coursePlan ? <CoursePlan plan={coursePlan} t={t} locale={locale} /> : null}
      <ul className="mt-2 space-y-2">
        {briefings.map(({ dive, diveSite, creatures }) => {
          const depth = diveSite
            ? diveSiteDepthText(t, diveSite, shop.depthUnit, profile.readerDepthUnit ?? null)
            : null;
          const site = diveSite?.name ?? t("trip.siteToBeConfirmed");
          const names = [dive.title, site].filter(
            (name, index, all): name is string => !!name && all.indexOf(name) === index,
          );
          return (
            <li key={dive.id} className="text-sm">
              <span className="font-semibold">
                {t("trip.diveNumber", { number: dive.diveNumber })}
              </span>{" "}
              · {[...names, depth].filter(Boolean).join(" · ")}
              {creatures.length > 0 ? (
                <span className="block">
                  {t("trip.lookFor")}: {creatures.map((card) => card.name).join(", ")}
                </span>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Rule>
  );
}

/**
 * **A departure on paper**: what the public trip page prints,
 * framed (`embed/trip/[id]`) or not. The page's screen never reaches a
 * printer: this sheet is drawn under it, shown only to the printer
 * (`data-paper-print-only`), and on paper a page holding a sheet is its
 * sheets (`globals.css`). No booking form, no control, and nothing a tap
 * would follow: the shop's number and address are words.
 *
 * It says what a diver reads before they buy, from the readers the screen
 * uses: when, with the year and the zone (paper outlives the week); what it
 * costs; whether it is full, sailed, on a hold or short of its head count;
 * what it asks of a diver; the day's dives with their depth and what to look
 * for; the conditions line; the cancellation window; and how to ask.
 *
 * **Never what the page keeps for a booked diver**: the meeting point stays
 * off, as it does on the screen (`TripHeader`'s `showMeetingPoint`), and no
 * booking, wait-list or handoff state is drawn, and a page opened by one of
 * those links (`bearer`) prints with no margin (`PublicPaperSheet`).
 */
export function TripPaperSheet({
  shop,
  trip,
  meetingDays,
  locale,
  t,
  now,
  status,
  minimumSeats,
  conditionsLine,
  requirementSentence,
  briefings,
  profile,
  bearer,
}: {
  shop: Shop;
  trip: Trip;
  meetingDays: readonly TripMeetingDay[];
  locale: string;
  t: DiverTranslator;
  now: Date;
  /** Whether the boat has sailed or filled; null while it still sells. */
  status: "sailed" | "full" | null;
  minimumSeats: MinimumSeatsState;
  conditionsLine: ReactNode;
  requirementSentence: string | null;
  briefings: readonly DiveBriefing[];
  profile: DayProfileFacts;
  /** The URL carries a booking, wait-list or handoff link. */
  bearer: boolean;
}) {
  const zone = shop.timezone;
  const currency = toShopCurrency(shop.currency);
  const price = perDiverBookingPriceCents(trip, trip.course);
  const otherPrices = otherSeatPriceLines(trip, currency, locale, t);
  const course = trip.course
    ? resolveCourseContentDepths(
        withLocalizedTemplateCopy(trip.course, locale),
        courseDepthFormat(t, shop.depthUnit),
      )
    : null;
  return (
    <PublicPaperSheet
      shop={shop}
      pageName="departure-public-trip"
      identity={[
        shop.name,
        trip.title,
        `${formatPaperDateTime(trip.startsAt, locale, zone)} · ${zone}`,
      ]}
      path={publicTripPath(shop.slug, trip.id)}
      locale={locale}
      t={t}
      now={now}
      bearer={bearer}
    >
      <h1 className="font-brand-display text-xl leading-tight font-extrabold">{trip.title}</h1>
      <PaperDates trip={trip} meetingDays={meetingDays} locale={locale} zone={zone} t={t} />
      {trip.isPrivate ? <p className="mt-1 text-sm">{t("trip.privateCharter")}</p> : null}
      {trip.course ? (
        <p className="mt-1 text-sm">
          {t("trip.courseSession")} · {trip.course.title}
        </p>
      ) : null}
      {trip.description ? <p className="mt-3 text-sm">{trip.description}</p> : null}
      {price !== null ? (
        <p className="mt-3 text-base font-semibold tabular-nums">
          {formatMoneyScanned(price, currency, locale)} {perDiverWords(shop, t)}
        </p>
      ) : null}
      {otherPrices.length > 0 ? (
        <p className="text-sm tabular-nums">{otherPrices.map(({ line }) => line).join(" · ")}</p>
      ) : null}
      <PaperStanding
        status={status}
        conditionsHold={trip.conditionsHold}
        minimumSeats={minimumSeats}
        locale={locale}
        zone={zone}
        t={t}
      />
      {requirementSentence ? (
        <Rule>
          <p className="text-sm">{requirementSentence}</p>
        </Rule>
      ) : null}
      {course ? (
        <CourseAdmission
          certificationRequired={
            course.minimumCertificationLevel
              ? t("course.certificationOrHigher", {
                  level: t(`course.certificationLevels.${course.minimumCertificationLevel}`),
                })
              : t("course.noCertification")
          }
          minimumAge={course.minimumAge}
          shopNote={course.prerequisiteNote}
          t={t}
        />
      ) : null}
      <PaperDay shop={shop} briefings={briefings} profile={profile} locale={locale} t={t} />
      <Rule>
        {conditionsLine}
        {status === "sailed" ? null : <TripTerms shop={shop} trip={trip} locale={locale} />}
      </Rule>
    </PublicPaperSheet>
  );
}
