import Link from "next/link";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { buttonClass } from "@/components/ui/button";
import type { StaffMessages } from "@/i18n/staff-messages";

/**
 * How a week-addressed surface steps between weeks: links on one `?week=` grammar
 * (`src/lib/crew-and-boats/week-board.ts`), stateless, so safe on either side of the client boundary.
 */
export function WeekPager({
  rangeLabel,
  previousHref,
  nextHref,
  thisWeekHref,
  words,
  className = "",
}: {
  rangeLabel: string;
  previousHref: string;
  nextHref: string;
  /** Null on the current week: absent, not disabled. */
  thisWeekHref: string | null;
  words: Pick<StaffMessages["schedule"]["week"], "previous" | "next" | "thisWeek">;
  className?: string;
}) {
  return (
    // `flex-wrap` with `whitespace-nowrap` parts, so the way back drops to its own line, not mid-word.
    <div className={`flex flex-wrap items-center gap-2 ${className}`.trim()}>
      <Link
        href={previousHref}
        scroll={false}
        aria-label={words.previous}
        className={buttonClass({ variant: "secondary", size: "icon" })}
      >
        <DiveDayIcon name="chevron-left" />
      </Link>
      <Link
        href={nextHref}
        scroll={false}
        aria-label={words.next}
        // Copy-free, for the e2e board crawl.
        data-week-step="next"
        className={buttonClass({ variant: "secondary", size: "icon" })}
      >
        <DiveDayIcon name="chevron-right" />
      </Link>
      <p className="ms-2 text-base font-semibold tracking-tight whitespace-nowrap tabular-nums">
        {rangeLabel}
      </p>
      {thisWeekHref ? (
        <Link
          href={thisWeekHref}
          scroll={false}
          className={buttonClass({
            variant: "link",
            size: "md",
            className: "whitespace-nowrap",
          })}
        >
          {words.thisWeek}
        </Link>
      ) : null}
    </div>
  );
}
