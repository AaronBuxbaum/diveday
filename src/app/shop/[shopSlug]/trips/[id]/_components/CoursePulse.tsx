import Link from "next/link";
import { sectionCardClass } from "@/components/ui/card";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { CoursePulse as CoursePulseData } from "@/features/training/course-pulse";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import { formatDateTimeTz } from "@/lib/time/format";
import { claimCourseFollowupAction, saveCourseTeachingNoteAction } from "../course-pulse-actions";
import { CourseFollowupForm } from "./CourseFollowupForm";
import { CourseTeachingNoteForm } from "./CourseTeachingNoteForm";

const PULSE_WORDS = [
  "trips.coursePulse",
  "trips.details.optionalHint",
  "words.busy.saving",
  "shared.undoToast",
] as const;

export function CoursePulse({
  pulse,
  tripId,
  locale,
  timeZone,
}: {
  pulse: CoursePulseData | null;
  tripId: string;
  locale: string;
  timeZone: string;
}) {
  if (!pulse) return null;
  const t = staffTranslator(locale);
  return (
    <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={PULSE_WORDS}>
      <section
        className={sectionCardClass({ className: "my-4" })}
        aria-labelledby="course-preparation"
      >
        <h2 id="course-preparation" className={SECTION_TITLE_CLASS}>
          {t("trips.coursePulse.heading")}
        </h2>
        <p className="mt-1 text-sm text-muted">
          {t("trips.coursePulse.summary", { count: pulse.complete, total: pulse.rows.length })}
        </p>
        {pulse.rows.length ? (
          <ul className="mt-3 space-y-2 text-base">
            {pulse.rows.map((row) => {
              const followup = pulse.followupByBooking.get(row.bookingId);
              return (
                <li
                  key={row.bookingId}
                  className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 ${row.items.length ? "" : "text-muted"}`}
                >
                  <Link
                    href={`#booking-${row.bookingId}`}
                    className="inline-flex min-h-11 items-center underline underline-offset-4"
                  >
                    {row.fullName}
                  </Link>
                  <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="min-w-0 max-w-full break-words text-muted">
                      {row.items.length
                        ? row.items.map((item) => t(`trips.coursePulse.items.${item}`)).join(" · ")
                        : t("trips.coursePulse.complete")}
                    </span>
                    {row.items.length && followup ? (
                      <>
                        <span className="text-sm text-muted">
                          {followup.ownerId
                            ? t("trips.coursePulse.followup.owner", {
                                name: followup.ownerName ?? t("trips.coursePulse.items.staff"),
                              })
                            : t("trips.coursePulse.followup.unassigned")}
                          {followup.ownerId
                            ? ` · ${t("trips.coursePulse.followup.inProgress")}`
                            : null}
                        </span>
                        {!followup.ownerId || followup.canRelease ? (
                          <CourseFollowupForm
                            action={claimCourseFollowupAction.bind(null, {
                              tripId,
                              bookingId: row.bookingId,
                            })}
                            revision={followup.revision}
                            intent={followup.ownerId ? "release" : "claim"}
                            name={row.fullName}
                          />
                        ) : null}
                      </>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-3 text-sm text-muted">{t("trips.coursePulse.empty")}</p>
        )}
        <CourseTeachingNoteForm
          tripId={tripId}
          note={pulse.note}
          action={saveCourseTeachingNoteAction.bind(null, tripId)}
        />
        {pulse.noteAt && pulse.noteBy ? (
          <p className="mt-2 text-xs text-muted">
            {t("trips.coursePulse.attribution", {
              name: pulse.noteBy,
              zone: timeZone,
              when: formatDateTimeTz(pulse.noteAt, locale, timeZone),
            })}
          </p>
        ) : null}
      </section>
    </StaffIntlProvider>
  );
}
