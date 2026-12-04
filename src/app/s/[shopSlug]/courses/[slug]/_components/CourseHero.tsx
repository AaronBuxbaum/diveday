import Link from "next/link";
import type { ReactNode } from "react";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { StoredPhoto } from "@/components/StoredPhoto";
import { buttonClass, tapTargetLinkClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { groupLabelClass } from "@/components/ui/group-label";
import { FIGURE_CLASS } from "@/components/ui/typography";
import type { Course } from "@/db/schema";
import type { DiverTranslator } from "@/i18n/messages";
import { minorToMajor, type ShopCurrency } from "@/lib/money/money";
import { publicTripPath } from "@/lib/public-site/public-routes";
import { cachedFormatter } from "@/lib/time/intl-cache";
import { resolveImageAlt } from "@/lib/training/courses";
import { isFull } from "@/lib/trips/trips";
import { type CourseSession, firstBookableCourseSession, sessionFacts } from "./CourseSessions";

/**
 * The diver-facing course page, in sections. Each renders nothing when the shop
 * left it empty, so a half-written page degrades to a shorter page rather than
 * to a row of empty headings.
 *
 * The composition is shaped like the course, not like a card pile (design
 * principle 11): the hero brings course facts beside its photograph, the
 * day-by-day plan is a timeline, includes read as two quiet columns, and the
 * one tinted panel on the page is the booking moment — which also holds the
 * page's one primary action (principle 8). Everything else is type, space,
 * and hairlines.
 */

export function CourseHero({
  course,
  totalCents,
  currency,
  locale,
  t,
  facts = [],
  inquiryHref = null,
  admission,
  nextDate,
}: {
  course: Course;
  totalCents: number | null;
  /** The shop's currency — a Cozumel shop's course price is pesos, not dollars. */
  currency: ShopCurrency;
  /** The shop's locale — money and dates on a public page follow it, not the server's. */
  locale: string;
  t: DiverTranslator;
  /**
   * Logistics beside the price. Admission facts remain in CourseAdmission,
   * passed as the admission slot so each is still stated in one place.
   */
  facts?: Array<{ label: string; value: string }>;
  /**
   * Where "Ask the shop" goes when the course can also run privately: the
   * page's own inquiry form. Null when the shop has no inbox to ask.
   */
  inquiryHref?: string | null;
  admission?: ReactNode;
  nextDate?: { label: string; dates: string; href: string; action: string; full: boolean } | null;
}) {
  // A private session has its own price on the row (`private_price_cents`),
  // but it is never stated here: whether it is per diver or per group is the
  // shop's to explain, so the hero only says the option exists.
  const privateAvailable = (course.privatePriceCents ?? 0) > 0;
  // Whole major units: a hero price reads as a headline, and the trailing
  // ".00" is noise. `minorToMajor` (not a literal 100) is what keeps a
  // ¥48,000 course from rendering as ¥480.
  const money = cachedFormatter("num", Intl.NumberFormat, locale, {
    style: "currency",
    currency: currency.toUpperCase(),
    maximumFractionDigits: 0,
  });
  return (
    // Facts lead the reading order; the retained photo supports them at a
    // width its source can supply (public visual audit P1, issue #3140).
    <SectionCard as="div" padding="none" className="overflow-hidden">
      <div className={course.heroImageUrl ? "md:grid md:grid-cols-2 md:items-start" : undefined}>
        <div className="min-w-0 p-6 sm:p-8">
          <ShopPageHeader
            eyebrow={t("course.agencyCourse", {
              // The bare code, deliberately: this eyebrow spent a while expanding
              // the acronym ("PADI (Professional Association of Diving
              // Instructors) course", task 5), and a forty-character legal name
              // in tracking-wide caps was the loudest line on the card while
              // changing no reader's decision — a newcomer learns what PADI is
              // from the shop, not from a certification body's full name
              // (2026-08-28 diver-views design review). `courses.agency` is free
              // text a shop types, so uppercase is a rendering, never a gate.
              agency: course.agency.toUpperCase(),
            })}
            title={course.title}
            description={course.summary ?? undefined}
          />
          <div className="mt-4 flex flex-wrap items-center gap-4">
            {totalCents === null ? null : (
              <p className={FIGURE_CLASS}>
                {money.format(minorToMajor(totalCents, currency))}
                <span className="ml-2 text-sm font-normal text-muted">{t("common.perDiver")}</span>
              </p>
            )}
            {privateAvailable ? (
              <p className="text-sm text-muted">
                {course.isIntroCourse
                  ? t("course.privateSessionAvailable")
                  : t("course.privateAvailable")}
                {inquiryHref ? (
                  <>
                    {" · "}
                    <a href={inquiryHref} className="font-medium text-primary hover:underline">
                      {t("course.privateAsk")}
                    </a>
                  </>
                ) : null}
              </p>
            ) : null}
          </div>
          {facts.length > 0 ? (
            <dl aria-label={t("course.atAGlance")} className="mt-5 flex flex-wrap gap-x-10 gap-y-3">
              {facts.map((fact) => (
                <div key={fact.label} className="min-w-0">
                  <dt className={groupLabelClass()}>{fact.label}</dt>
                  <dd className="mt-0.5 text-sm font-medium">{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
        {course.heroImageUrl ? (
          <StoredPhoto
            src={course.heroImageUrl}
            alt={resolveImageAlt(
              course.heroImageAlt,
              t("course.photoAltFallback", { course: course.title, n: 1 }),
            )}
            className="aspect-[3/2] w-full sm:aspect-auto sm:h-56 md:h-80"
            sizes="(min-width: 1152px) 552px, (min-width: 768px) 48vw, 100vw"
            priority
          />
        ) : null}
      </div>
      {admission || nextDate ? (
        <div className="px-6 pb-6 sm:px-8 sm:pb-8">
          {admission}
          {nextDate ? (
            <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
              <div>
                <p className={groupLabelClass()}>{nextDate.label}</p>
                <p className="mt-1 font-medium">{nextDate.dates}</p>
              </div>
              <Link
                href={nextDate.href}
                className={buttonClass({ variant: nextDate.full ? "secondary" : "primary" })}
              >
                {nextDate.action}
              </Link>
            </div>
          ) : null}
        </div>
      ) : null}
    </SectionCard>
  );
}

/**
 * The single home for who may enroll. Admission used to be stated twice — a
 * "Prerequisite" chip in the spec row and again here — which is duplication a
 * shop can only get wrong: the two drift, and a diver reads whichever suits.
 *
 * One type-led line now, no card: the agency's gate (and the minimum age when
 * there is one) in the foreground, and the shop's own prose labelled as the
 * shop talking. The two kinds of claim stay visibly distinct — which is how a
 * diver is kept from believing shop prose ("or a qualifying certification…")
 * overrides the card the desk will actually check.
 */
export function CourseAdmission({
  certificationRequired,
  minimumAge,
  shopNote,
  medicalQuestionsHref,
  t,
}: {
  certificationRequired: string;
  minimumAge: number | null;
  shopNote: string | null;
  /**
   * The waiver's medical questions, read-only, before the diver pays (issue
   * #4329): a doctor's sign-off takes days a holiday booking may not have.
   * Left out on paper, where a link goes nowhere.
   */
  medicalQuestionsHref?: string;
  t: DiverTranslator;
}) {
  return (
    <section aria-labelledby="who-can-enroll" className="mt-8 max-w-2xl">
      <h2 id="who-can-enroll" className={groupLabelClass()}>
        {t("course.whoCanEnroll")}
      </h2>
      <p className="mt-1.5 text-lg font-medium">
        {certificationRequired}
        {minimumAge ? (
          <>
            {/* The spaces live outside the aria-hidden span: a screen reader
                that drops the hidden separator must still hear a word break
                between the two claims, not "…or higherAges 12 and up" — this
                is the page's admission line, the one safety-adjacent sentence
                on it. */}{" "}
            <span aria-hidden="true" className="text-muted">
              ·
            </span>{" "}
            {t("course.agesAndUp", { age: minimumAge })}
          </>
        ) : null}
      </p>
      {shopNote ? (
        <>
          <h3 className={`mt-4 ${groupLabelClass()}`}>{t("course.fromTheShop")}</h3>
          <p className="mt-1 text-sm leading-relaxed text-muted">{shopNote}</p>
        </>
      ) : null}
      {medicalQuestionsHref ? (
        <p className="mt-2 text-sm">
          <Link
            href={medicalQuestionsHref}
            className={`${tapTargetLinkClass} font-medium text-primary hover:underline`}
          >
            {t("course.medicalQuestionsLink")}
          </Link>
        </p>
      ) : null}
    </section>
  );
}

/** The dates panel's featured session, brought into the opening (principle 10). */
export function courseHeroDate(
  sessions: readonly CourseSession[],
  shopSlug: string,
  timezone: string,
  locale: string,
  t: DiverTranslator,
  waitlistOn = true,
) {
  const next = firstBookableCourseSession(sessions);
  if (!next) return null;
  const full = isFull(next);
  return {
    label: next === sessions[0] ? t("course.nextDate") : t("course.nextOpenDate"),
    dates: sessionFacts(next, timezone, locale, t).dates,
    href: publicTripPath(shopSlug, next.id),
    action: full
      ? waitlistOn
        ? t("course.joinWaitList")
        : t("course.seeFullDate")
      : t("course.enrollOnThisDate"),
    full,
  };
}
