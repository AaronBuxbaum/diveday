/**
 * **The week's rows: a day each, except a run of days already gone by with nothing on them, which
 * is one row**. The week starts Monday, so on a Saturday the desk scrolled past five "No boats"
 * rows to reach today.
 */
export type WeekRow<Day> = { kind: "day"; day: Day } | { kind: "quiet"; days: Day[] };

export function weekRows<Day extends { isPast: boolean }>(
  days: readonly Day[],
  isEmpty: (day: Day) => boolean,
): WeekRow<Day>[] {
  const rows: WeekRow<Day>[] = [];
  let run: Day[] = [];
  const flush = () => {
    if (run.length > 1) rows.push({ kind: "quiet", days: run });
    else for (const day of run) rows.push({ kind: "day", day });
    run = [];
  };
  for (const day of days) {
    if (day.isPast && isEmpty(day)) {
      run.push(day);
      continue;
    }
    flush();
    rows.push({ kind: "day", day });
  }
  flush();
  return rows;
}
