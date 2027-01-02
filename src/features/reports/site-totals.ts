import { isOneOf } from "@/lib/platform/is-one-of";
import { DIRECT_SOURCE } from "@/lib/reports/site-visits";
import {
  type CalendarDate,
  calendarDateInTimezone,
  calendarDateToUtcMidnight,
  shiftCalendarDate,
} from "@/lib/time/calendar-date";

export const SITE_PERIODS = ["7", "28", "90"] as const;
export type SitePeriodLength = (typeof SITE_PERIODS)[number];

export type SitePeriod = {
  length: SitePeriodLength;
  /** The start of the equally long period this one is compared with. */
  before: Date;
  from: Date;
  to: Date;
  days: CalendarDate[];
};

/** The last `length` UTC days, today included. */
export function sitePeriod(asked: unknown, now: Date): SitePeriod {
  const length = isOneOf(SITE_PERIODS, asked) ? asked : "28";
  const size = Number(length);
  const today = calendarDateInTimezone(now, "UTC");
  const days = Array.from({ length: size }, (_, index) =>
    shiftCalendarDate(today, index - size + 1),
  );
  const first = shiftCalendarDate(today, 1 - size);
  return {
    length,
    before: calendarDateToUtcMidnight(shiftCalendarDate(first, -size)),
    from: calendarDateToUtcMidnight(first),
    to: calendarDateToUtcMidnight(shiftCalendarDate(today, 1)),
    days,
  };
}

export type VisitorDay = {
  day: CalendarDate;
  source: string | null;
  campaign: string | null;
  demo: boolean;
  contact: boolean;
  setup: boolean;
};

export type SiteTotals = { visitors: number; demo: number; contact: number; setup: number };

export function visitorTotals(visitors: readonly VisitorDay[]): SiteTotals {
  const having = (step: "demo" | "contact" | "setup") =>
    visitors.filter((visitor) => visitor[step]).length;
  return {
    visitors: visitors.length,
    demo: having("demo"),
    contact: having("contact"),
    setup: having("setup"),
  };
}

export type SourceRow = SiteTotals & { source: string; campaign: string | null };

/** Arrivals by source and campaign, the busiest first. */
export function sourceRows(visitors: readonly VisitorDay[]): SourceRow[] {
  const groups = new Map<string, VisitorDay[]>();
  for (const visitor of visitors) {
    const key = JSON.stringify([visitor.source ?? DIRECT_SOURCE, visitor.campaign]);
    groups.set(key, [...(groups.get(key) ?? []), visitor]);
  }
  return [...groups.values()]
    .flatMap((group) => {
      const [first] = group;
      if (!first) return [];
      const { source, campaign } = first;
      return [{ source: source ?? DIRECT_SOURCE, campaign, ...visitorTotals(group) }];
    })
    .sort((a, b) => b.visitors - a.visitors || a.source.localeCompare(b.source, "en"));
}
