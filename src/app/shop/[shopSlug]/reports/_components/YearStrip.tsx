import Link from "next/link";
import { Fragment } from "react";
import type { ShopYearCell, ShopYearFill } from "@/features/reports/shop-year";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatCalendarDate } from "@/lib/time/calendar-date";

/**
 * **The year as fifty-odd weeks of days** — one square
 * per day, seven rows deep, the water deepening with how full that day's boats were, today
 * outlined, with future days shown as outlined calendar context.
 */

/** The lagoon at four strengths: no boat, a thin boat, a good boat, a full one. */
export const FILL_CLASS: Record<ShopYearFill, string> = {
  0: "bg-surface-sunken",
  1: "bg-primary/25",
  2: "bg-primary/55",
  3: "bg-primary",
};

/** What a square's hover text is worded from. */
// copy-type-ok: there when the rule was set
type DayWords = { t: StaffTranslator; locale: string; firstDay: string };

export function YearStrip({
  cells,
  months = [],
  words,
  row,
}: {
  cells: ShopYearCell[];
  /** The month markers above the strip: a label, the column it starts in (1-based), and its report. */
  months?: { key: string; label: string; column: number; href: string }[];
  words: DayWords;
  /** One row of days instead of weeks: the month's strip. */
  row?: { days: number };
}) {
  if (row) {
    return (
      <div
        className="grid gap-[3px]"
        style={{ gridTemplateColumns: `repeat(${row.days}, minmax(0, 1fr))` }}
        aria-hidden="true"
      >
        {cells.map((cell) =>
          cell.day === null ? null : <DaySquare key={cell.day} cell={cell} words={words} />,
        )}
      </div>
    );
  }
  const weeks = Math.ceil(cells.length / 7);
  const columns = { gridTemplateColumns: `repeat(${weeks}, minmax(0, 1fr))` };
  return (
    <div>
      <nav aria-label={words.t("reports.chooseMonth")}>
        <ul className="-mx-4 mb-1 flex gap-2 overflow-x-auto px-4 py-1.5 sm:hidden">
          {months.map((month) => (
            <li key={month.key} className="shrink-0">
              <Link
                href={month.href}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-lg bg-surface-sunken px-3 text-sm font-medium text-foreground"
              >
                {month.label}
              </Link>
            </li>
          ))}
        </ul>
        <div className="grid gap-x-[3px] text-[10px] text-muted tabular-nums" style={columns}>
          {months.map((month, index) => {
            const gridColumn = `${month.column} / ${months[index + 1]?.column ?? weeks + 1}`;
            return (
              <Fragment key={month.key}>
                <span
                  aria-hidden="true"
                  style={{ gridColumn }}
                  className="-my-3.5 flex min-h-11 items-center sm:hidden"
                >
                  {month.label}
                </span>
                <Link
                  href={month.href}
                  style={{ gridColumn }}
                  className="-my-3.5 flex min-h-11 items-center underline-offset-2 hover:text-foreground hover:underline max-sm:hidden"
                >
                  {month.label}
                </Link>
              </Fragment>
            );
          })}
        </div>
      </nav>
      <div
        className="mt-1 grid grid-flow-col grid-rows-7 gap-[3px]"
        style={columns}
        aria-hidden="true"
      >
        {cells.map((cell, index) =>
          cell.day === null ? (
            // A square before the year's first day: the grid keeps the week's
            // shape, and nothing is drawn in it.
            // biome-ignore lint/suspicious/noArrayIndexKey: padding squares have no identity but their position.
            <span key={`pad-${index}`} className="aspect-square" />
          ) : (
            <DaySquare key={cell.day} cell={cell} words={words} />
          ),
        )}
      </div>
    </div>
  );
}

function dayTitle(cell: ShopYearCell, { t, locale, firstDay }: DayWords): string {
  const day = formatCalendarDate(cell.day ?? firstDay, locale);
  if (cell.isFuture) return t("reports.year.stripFutureDay", { day });
  if (cell.boats === 0) return t("reports.year.stripQuietDay", { day });
  return t("reports.year.stripDay", { day, divers: cell.divers, boats: cell.boats });
}

/** One day's square. */
function DaySquare({ cell, words }: { cell: ShopYearCell; words: DayWords }) {
  return (
    <span
      title={dayTitle(cell, words)}
      className={`aspect-square rounded-[2px] ${cell.isFuture ? "border border-dashed border-border" : FILL_CLASS[cell.fill]} ${
        cell.isToday
          ? "outline-2 -outline-offset-2 outline-foreground max-sm:outline-1 max-sm:-outline-offset-1"
          : ""
      }`.trim()}
    />
  );
}
