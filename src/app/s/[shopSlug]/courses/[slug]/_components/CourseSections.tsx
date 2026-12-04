import { DiveDayIcon } from "@/components/DiveDayIcon";
import { StoredPhoto } from "@/components/StoredPhoto";
import { DisclosureCaret } from "@/components/ui/DisclosureCaret";
import { groupLabelClass } from "@/components/ui/group-label";
import { ITEM_TITLE_CLASS, LEAD_TITLE_CLASS } from "@/components/ui/typography";
import type { DiverTranslator } from "@/i18n/messages";
import {
  type CourseFaq,
  type CourseGalleryPhoto,
  type CourseScheduleDay,
  formatScheduleDayTime,
  resolveImageAlt,
} from "@/lib/training/courses";

export function CourseOverview({ overview, t }: { overview: string | null; t: DiverTranslator }) {
  if (!overview?.trim()) return null;
  return (
    <section id="about" aria-labelledby="about-heading" className="mt-12 max-w-2xl scroll-mt-8">
      <h2 id="about-heading" className={LEAD_TITLE_CLASS}>
        {t("course.aboutHeading")}
      </h2>
      {overview
        .split(/\n\s*\n/)
        .map((paragraph) => paragraph.trim())
        .filter(Boolean)
        .map((paragraph) => (
          <p key={paragraph.slice(0, 40)} className="mt-4 leading-relaxed">
            {paragraph}
          </p>
        ))}
    </section>
  );
}

/**
 * The day-by-day plan as a timeline the eye can walk — a rail of hollow dots
 * down the left, one node per day — rather than a stack of bordered cards
 * that all weighed the same. The shape *is* the information: a three-day
 * course looks like three steps on one path.
 */
export function CourseSchedule({
  days,
  groupSize = null,
  locale,
  t,
}: {
  days: CourseScheduleDay[];
  /**
   * The shop's group-size line ("Maximum 8 students per instructor"). It sits
   * with how the course runs, not in the hero, so the header carries one
   * number and the session row's seat count is the only capacity there
   * (visual review 2026-10-24, layer 7).
   */
  groupSize?: string | null;
  /** The negotiated request locale — a clock time reads "14:00" or "2:00 PM" by it, never by the server's. */
  locale: string;
  t: DiverTranslator;
}) {
  if (days.length === 0 && !groupSize) return null;
  return (
    <section id="how-it-runs" className="mt-14 scroll-mt-8">
      <h2 className={LEAD_TITLE_CLASS}>{t("course.howItRunsHeading")}</h2>
      {groupSize ? (
        <dl className="mt-4">
          <dt className={groupLabelClass()}>{t("course.groupSize")}</dt>
          <dd className="mt-0.5 text-sm font-medium">{groupSize}</dd>
        </dl>
      ) : null}
      {/* The rail lives on a wrapper div, not inside the <ol> — an ol may
          contain only li children, and a decorative span in there is invalid
          HTML even when browsers tolerate it. Dots are hollow (surface-filled)
          so the line reads as passing behind them. Purely decorative — the
          ordered list already carries the sequence for a screen reader. */}
      {days.length === 0 ? null : (
        <div className="relative mt-8 max-w-3xl">
          <span aria-hidden="true" className="absolute top-2 bottom-2 left-[5px] w-px bg-border" />
          <ol>
            {days.map((day) => {
              const time = formatScheduleDayTime(day, locale);
              return (
                <li key={day.title} className="relative pb-10 pl-8 last:pb-0">
                  {/* `top-2`: the 11px ring's centre on the title's cap centre,
                    8px down a 28px `text-lg` line, where the rail starts too.
                    At `top-1.5` it rode 2px high (K-562). */}
                  <span
                    aria-hidden="true"
                    className="absolute top-2 left-0 size-[11px] rounded-full border-2 border-primary bg-surface"
                  />
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                    <h3 className={ITEM_TITLE_CLASS}>{day.title}</h3>
                    {time ? <p className="text-base tabular-nums text-muted">{time}</p> : null}
                  </div>
                  {day.meetingPlace ? (
                    <p className="mt-1 text-sm font-medium">{day.meetingPlace}</p>
                  ) : null}
                  {day.items.length > 0 ? (
                    <ul className="mt-2 grid gap-1.5 text-sm text-muted">
                      {day.items.map((item) => (
                        <li key={item}>{item}</li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}

export function CourseIncludes({
  includes,
  excludes,
  t,
}: {
  includes: string[];
  excludes: string[];
  t: DiverTranslator;
}) {
  if (includes.length === 0 && excludes.length === 0) return null;
  return (
    <section id="included" className="mt-14 scroll-mt-8">
      <h2 className={LEAD_TITLE_CLASS}>{t("course.feeCovers")}</h2>
      {/* Two quiet columns, no boxes — the ✓ and – glyphs carry the split, and
          the muted ink on the right keeps "not included" from competing with
          what the diver is actually buying. */}
      <div className="mt-6 grid max-w-3xl gap-x-12 gap-y-8 sm:grid-cols-2">
        {includes.length > 0 ? (
          <div>
            <h3 className={groupLabelClass("primary")}>{t("trip.packProvided")}</h3>
            <ul className="mt-3 grid gap-2 text-sm">
              {includes.map((item) => (
                <li key={item} className="flex gap-2">
                  <DiveDayIcon name="check" className="mt-0.5 size-4 shrink-0 text-success" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {excludes.length > 0 ? (
          <div>
            <h3 className={groupLabelClass()}>{t("course.notIncludedHeading")}</h3>
            <ul className="mt-3 grid gap-2 text-sm text-muted">
              {excludes.map((item) => (
                <li key={item} className="flex gap-2">
                  <span aria-hidden="true">–</span>
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function CourseGallery({
  photos,
  title,
  t,
}: {
  /** Each photo carries its own caption; a blank one falls back to a generated caption. */
  photos: CourseGalleryPhoto[];
  title: string;
  t: DiverTranslator;
}) {
  if (photos.length === 0) return null;
  return (
    <section className="mt-12">
      <h2 className="sr-only">{t("course.galleryHeading", { course: title })}</h2>
      {/* One scroll-snap row (visual review 2026-10-24, B34): on a phone the
          tiles run past the edge and the row's own padding lets the last one
          come fully into view; three fit a desktop row. A caption shows only
          when the photo's record has one. */}
      <ul className="-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 sm:mx-0 sm:scroll-px-0 sm:px-0">
        {photos.map(({ url, alt }, index) => (
          <li key={url} className="w-64 shrink-0 snap-start sm:w-[calc((100%-1.5rem)/3)]">
            <figure>
              <StoredPhoto
                src={url}
                // The hero photo claims "photo 1"; gallery photos continue from 2.
                alt={resolveImageAlt(
                  alt,
                  t("course.photoAltFallback", { course: title, n: index + 2 }),
                )}
                className="h-40 w-full rounded-inset border border-border sm:h-48"
                sizes="(min-width: 1152px) 360px, (min-width: 640px) 31vw, 16rem"
              />
              {alt.trim() ? (
                <figcaption className="mt-2 text-sm text-muted">{alt}</figcaption>
              ) : null}
            </figure>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function CourseFaqs({ faqs, t }: { faqs: CourseFaq[]; t: DiverTranslator }) {
  if (faqs.length === 0) return null;
  return (
    <section id="faqs" className="mt-14 max-w-3xl scroll-mt-8">
      <h2 className={LEAD_TITLE_CLASS}>{t("course.faqsHeading")}</h2>
      {/* Quiet disclosures on hairlines — a question list is a list, not a
          stack of cards; the borders that survive are the ones that separate.
          The chevron is the diver pages' one disclosure face, turning over
          open (visual review 2026-10-24, B35); it was a "+" that turned to
          an "×", which read as "add" and "remove". */}
      <div className="mt-4 divide-y divide-border border-y border-border">
        {faqs.map((faq) => (
          <details key={faq.question} className="group">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-3 font-medium [&::-webkit-details-marker]:hidden">
              {faq.question}
              <DisclosureCaret
                direction="down"
                className="size-4 shrink-0 text-muted transition-transform group-open:rotate-180"
              />
            </summary>
            <p className="pb-4 leading-relaxed text-muted">{faq.answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
