import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { LedgerGroup, LedgerRow } from "@/components/ui/ledger";
import { canonicalAgency } from "@/lib/training/courses";

/**
 * **The course roster as one ledger, grouped by agency** — ADR 20260827-the-shops-shelves, decision
 * 1 (the library pattern) in the open-ledger grammar of ADR 20260827-clearwater-surface-language.
 */

/** One course, already worded by the page — this file formats nothing. */
export type CourseRosterRow = {
  id: string;
  /** Raw `courses.agency`; canonicalised here into the group key. */
  agency: string;
  title: string;
  /** The editor. The row is the door to it. */
  href: string;
  /** What the tap does, for the whole-row link's accessible name. */
  linkLabel: string;
  /** The row's quiet facts, in one line: who it is open to, how long it runs, what it costs. */
  meta: ReactNode;
  /** Set for a course the shop has taken off its public catalog. */
  hiddenLabel?: string;
};

/** One agency's run of the roster, in the order the rows arrived. */
export type CourseRosterGroup = {
  /** `lower(trim(agency))` — the same key the query sorted by. */
  agency: string;
  courses: CourseRosterRow[];
};

/** Consecutive runs of one agency, never a re-sort. */
export function groupCoursesByAgency(rows: readonly CourseRosterRow[]): CourseRosterGroup[] {
  const groups: CourseRosterGroup[] = [];
  for (const row of rows) {
    const agency = canonicalAgency(row.agency);
    const open = groups.at(-1);
    if (open && open.agency === agency) open.courses.push(row);
    else groups.push({ agency, courses: [row] });
  }
  return groups;
}

export function CourseRoster({
  rows,
  className = "",
}: {
  rows: readonly CourseRosterRow[];
  className?: string;
}) {
  return (
    <div className={`space-y-8 ${className}`.trim()}>
      {groupCoursesByAgency(rows).map((group) => {
        const labelId = `agency-${group.agency}`;
        return (
          <LedgerGroup
            key={group.agency}
            as="h2"
            id={labelId}
            // An agency code is shop data — a proper noun — so it is upper-cased, never translated.
            label={group.agency.toUpperCase()}
          >
            <ul aria-labelledby={labelId}>
              {group.courses.map((course) => (
                <LedgerRow key={course.id} href={course.href} linkLabel={course.linkLabel} pad="lg">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2">
                      <span className={`font-medium ${course.hiddenLabel ? "text-muted" : ""}`}>
                        {course.title}
                      </span>
                      {course.hiddenLabel ? (
                        <Badge tone="neutral" size="sm">
                          {course.hiddenLabel}
                        </Badge>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-sm text-muted">{course.meta}</p>
                  </div>
                </LedgerRow>
              ))}
            </ul>
          </LedgerGroup>
        );
      })}
    </div>
  );
}
