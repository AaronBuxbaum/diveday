import { groupLabelClass } from "@/components/ui/group-label";
import { FIGURE_INLINE_CLASS } from "@/components/ui/typography";
import { dayAnchorId, type WeekLedgerRow } from "./WeekLedger";

/**
 * **Jump to a day**. A phone reads the week as one long column, and a diver looking for Saturday
 * scrolled past every boat before it. Plain fragment links, so it works before hydration and
 * without JavaScript.
 */
export function DayJumpStrip({
  rows,
  label,
}: {
  rows: readonly Pick<WeekLedgerRow, "dayKey" | "dayParts">[];
  label: string;
}) {
  const days: Pick<WeekLedgerRow, "dayKey" | "dayParts">[] = [];
  for (const row of rows) {
    if (days.at(-1)?.dayKey !== row.dayKey) days.push(row);
  }
  if (days.length < 2) return null;
  return (
    <section
      aria-label={label}
      className="table-scroll-shell -mx-4 mb-4 overflow-x-auto px-4 sm:mx-0 sm:px-0"
    >
      <ol className="grid auto-cols-[minmax(2.75rem,1fr)] grid-flow-col sm:flex sm:gap-1">
        {days.map(({ dayKey, dayParts }) => (
          <li key={dayKey}>
            <a
              href={`#${dayAnchorId(dayKey)}`}
              // Spoken whole: the month is drawn once on the rail above, but a
              // screen reader reading one link hears the whole date.
              aria-label={`${dayParts.weekday} ${dayParts.day} ${dayParts.month}`}
              className="flex min-h-12 flex-col items-center justify-center rounded-lg py-1 sm:min-w-12 sm:px-2 transition-colors hover:bg-surface focus-visible:focus-ring-inset"
            >
              <span className={groupLabelClass()}>{dayParts.weekday}</span>{" "}
              <span className={`${FIGURE_INLINE_CLASS} leading-tight`}>{dayParts.day}</span>
            </a>
          </li>
        ))}
      </ol>
    </section>
  );
}
