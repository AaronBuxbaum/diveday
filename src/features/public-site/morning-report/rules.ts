import { type CalendarDate, calendarDateInTimezone } from "@/lib/time/calendar-date";

/**
 * **The Morning Report** (glossary): a shop's public page of what its crews
 * wrote down after each dive this past week. Facts the crew recorded and
 * nothing else: the site, the visibility and current in the crew's own words,
 * and what they saw. No forecast, no adjective DiveDay adds, no rating.
 */

/** A species as the crew logged it: DiveDay's catalog slug, or the shop's own word. */
export type ReportSpecies = { slug: string | null; name: string | null };

export type MorningReportDive = {
  tripId: string;
  diveNumber: number;
  /** When the dive was over, else when it started, else the departure's time. */
  at: Date;
  siteName: string | null;
  boatName: string | null;
  visibility: string | null;
  current: string | null;
  species: ReportSpecies[];
};

export type MorningReportDay = { date: CalendarDate; dives: MorningReportDive[] };

function speciesKey(entry: ReportSpecies): string | null {
  if (entry.slug) return `slug:${entry.slug}`;
  const name = entry.name?.trim().toLocaleLowerCase();
  return name ? `name:${name}` : null;
}

function distinctSpecies(entries: readonly ReportSpecies[]): ReportSpecies[] {
  const seen = new Set<string>();
  const kept: ReportSpecies[] = [];
  for (const entry of entries) {
    const key = speciesKey(entry);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    kept.push(
      entry.slug
        ? { slug: entry.slug, name: null }
        : { slug: null, name: entry.name?.trim() ?? null },
    );
  }
  return kept;
}

/** The week's records by the shop's own day, newest first; a record with nothing to say is left out. */
export function morningReportDays(
  dives: readonly MorningReportDive[],
  timeZone: string,
): MorningReportDay[] {
  const byDay = new Map<CalendarDate, MorningReportDive[]>();
  for (const dive of dives) {
    const species = distinctSpecies(dive.species);
    if (!dive.visibility && !dive.current && species.length === 0) continue;
    const date = calendarDateInTimezone(dive.at, timeZone);
    const list = byDay.get(date) ?? [];
    list.push({ ...dive, species });
    byDay.set(date, list);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? 1 : a > b ? -1 : 0))
    .map(([date, list]) => ({
      date,
      dives: list.sort((a, b) => b.at.getTime() - a.at.getTime() || a.diveNumber - b.diveNumber),
    }));
}
