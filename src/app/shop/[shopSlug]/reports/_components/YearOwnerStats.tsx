import { groupLabelClass } from "@/components/ui/group-label";
import type { OwnerStats } from "@/features/reports/owner-stats";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { MonthFigures } from "./MonthFigures";
import { statFigures, statsAreEmpty } from "./stat-figures";

/**
 * **The year's divers, waivers and courses**, under its money: repeat divers, waivers in by the
 * boat and the day before, medical review time, and each course from asked to certified
 * (`readOwnerStats`, over the year so far). Informational only. Nothing counted, nothing drawn.
 */
export function YearOwnerStats({ stats, t }: { stats: OwnerStats; t: StaffTranslator }) {
  if (statsAreEmpty(stats)) return null;
  return (
    <div className="mt-10 space-y-10">
      <MonthFigures label={t("stats.figuresLabel")} figures={statFigures(stats, t)} columns={4} />
      {stats.courses.length > 0 ? (
        <section aria-labelledby="stats-courses">
          <h2 id="stats-courses" className={groupLabelClass()}>
            {t("stats.courses.title")}
          </h2>
          <ul className="mt-3 divide-y divide-border border-y border-border">
            {stats.courses.map((course) => (
              <li
                key={course.courseId}
                className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 py-3"
              >
                <span className="font-medium">{course.title}</span>
                <span className="text-muted tabular-nums">
                  {t("stats.courses.asked", { count: course.asked })}
                  {" · "}
                  {t("stats.courses.booked", { count: course.booked })}
                  {" · "}
                  {t("stats.courses.certified", { count: course.certified })}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
