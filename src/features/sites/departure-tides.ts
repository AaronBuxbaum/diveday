import { fetchTidePredictions } from "@/features/sites/tide-predictions";
import { fetchTideStation, stationLabel } from "@/features/sites/tide-stations";
import type { DiveMode, DockDayRhythm } from "@/lib/sites/diver-planning";
import {
  diveArrivalAt,
  type TidePreference,
  type TideWindow,
  tideWindowAt,
} from "@/lib/sites/tides";
import { calendarDateInTimezone } from "@/lib/time/calendar-date";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";

/**
 * **The tide at every site a departure visits** — ADR 20260907-noaa-tide-predictions.
 *
 * One composition for the three staff surfaces and the diver's page, so they
 * cannot disagree about which instant the water is read at: each dive's
 * arrival comes from the dock-day rhythm (`diveArrivalAt`), the predictions
 * come through the seam once per station and local day, and a site with no
 * station — or a station that answers nothing — contributes no entry at all.
 * The caller words the entries; nothing here is a sentence.
 */

export type DepartureTideDive = {
  diveNumber: number;
  /** `trip_dives.travel_minutes` for this leg, or null for the shop's figure. */
  travelMinutes: number | null;
  site: {
    name: string;
    tideStationId: string | null;
    tidePreference: TidePreference;
    expectedBottomTimeMinutes: number | null;
  } | null;
};

export type DepartureTideWindow = {
  diveNumber: number;
  siteName: string;
  /**
   * **Whose water this is** — NOAA's own name for the station, or `null`.
   *
   * The number beside it is a height turn rather than slack (ADR
   * 20260907's 2026-09-07 amendment), so a captain who knows the water applies
   * their own lag to it — and cannot, without knowing which station it came
   * from. Until issue #1732 the station's name reached exactly one surface,
   * the dive-site editor, which is the page the shop that typed a wrong id
   * never opens again; the divemaster reading a turn on the morning of the
   * trip had no way to ask whose tide it was.
   *
   * `null` is an ordinary answer here, as it is everywhere in this feature: a
   * station lookup that fails leaves the tide sentence exactly as it was. The
   * sentence is the product; this is the footnote.
   */
  stationLabel: string | null;
  arrival: Date;
  window: TideWindow;
  preference: TidePreference;
};

export async function tideWindowsForDeparture(input: {
  startsAt: Date;
  plannedDives: number;
  diveMode: DiveMode;
  dives: readonly DepartureTideDive[];
  rhythm: DockDayRhythm;
  timeZone: string;
  /**
   * How many days the departure runs over. **More than one and this answers
   * nothing**: the rhythm is laid over `startsAt`, and `plannedDives` on a
   * multi-day trip is the total across every day, so a day-two dive would be
   * given a day-one arrival instant and therefore the wrong water. Each day
   * has its own `trip_schedule_days.startsAt` and splitting the dives across
   * them is the real fix; until that exists, saying nothing is the only honest
   * answer a sentence beside a Book button can give.
   */
  scheduleDayCount?: number;
  /**
   * **This departure does not exist yet.** The add panel's composer asks what
   * the water would do for a departure a staffer is still typing, so the
   * sailed check below must not apply: there is no boat, nothing has gone, and
   * the time in the form is a proposal rather than a record. Without this the
   * panel silently answers nothing whenever its own default start time is more
   * than the late-arrival buffer old — which is every morning after about
   * half past nine, and was every run of the e2e fleet, whose frozen clock
   * sits exactly one buffer past the panel's 8:30 AM default.
   */
  proposed?: boolean;
  now?: Date;
  fetcher?: typeof fetch;
}): Promise<DepartureTideWindow[]> {
  if ((input.scheduleDayCount ?? 1) > 1) return [];
  // A departure that has sailed gets no tide line. Every one of these is
  // present tense -- "this departure reaches the site on the flood" -- so on a
  // past trip it is a live claim about where a boat is. The marine outlook
  // beside it has been gated to future departures all along
  // (`shouldShowAutomatedForecast`); this is the same rule through the app's
  // one buffered question.
  //
  // A *proposed* departure is exempt, because the claim it would make is
  // hypothetical rather than false -- see `proposed` above.
  if (!input.proposed && hasSailed(input.startsAt, input.now ?? nowDate())) return [];
  const withStations = input.dives.filter(
    (dive): dive is DepartureTideDive & { site: NonNullable<DepartureTideDive["site"]> } =>
      Boolean(dive.site?.tideStationId),
  );
  if (withStations.length === 0) return [];
  const day = calendarDateInTimezone(input.startsAt, input.timeZone);
  const legTravelTimes = input.dives.map((dive) => dive.travelMinutes);
  const siteBottomTimes = input.dives.map((dive) => dive.site?.expectedBottomTimeMinutes ?? null);
  const planned = withStations.flatMap((dive) => {
    const stationId = dive.site.tideStationId;
    if (!stationId) return [];
    const arrival = diveArrivalAt(input.startsAt, input.rhythm, dive.diveNumber, {
      plannedDives: input.plannedDives,
      siteBottomTimes,
      legTravelTimes,
      diveMode: input.diveMode,
    });
    if (!arrival) return [];
    return [{ dive, stationId, arrival }];
  });

  // **Concurrent, and still in the order the dives are planned.** The seam
  // shares one in-flight promise per station and local day, so a two-tank day
  // on one station costs one request either way — but this ran sequentially,
  // and a four-dive itinerary across four stations therefore cost four
  // *serial* four-second timeouts whenever NOAA was unreachable, on the
  // unauthenticated page a diver books from. `Promise.all` keeps the order.
  //
  // **The station lookups go in the same breath, never after** (issue #1732).
  // They are a second four-second bound per station, so a serial pass would
  // double that page's worst case rather than leaving it where it is: started
  // together, the slowest of the two is the whole cost. Both seams share an
  // in-flight promise per key, so a two-tank day on one station still asks
  // once for each.
  const [tables, stations] = await Promise.all([
    Promise.all(planned.map((entry) => fetchTidePredictions(entry.stationId, day, input.fetcher))),
    Promise.all(planned.map((entry) => fetchTideStation(entry.stationId, input.fetcher))),
  ]);

  const results: DepartureTideWindow[] = [];
  planned.forEach((entry, index) => {
    const predictions = tables[index];
    if (!predictions) return;
    const window = tideWindowAt(predictions, entry.arrival);
    if (!window) return;
    // Read after the two refusals above, deliberately: a station that answered
    // while the predictions did not still gets no entry, because there is no
    // sentence for the footnote to sit under. The converse — predictions
    // without a station — is the one this field exists to answer `null` for.
    const station = stations[index];
    results.push({
      diveNumber: entry.dive.diveNumber,
      siteName: entry.dive.site.name,
      stationLabel: station ? stationLabel(station) : null,
      arrival: entry.arrival,
      window,
      preference: entry.dive.site.tidePreference,
    });
  });
  return results;
}

/**
 * **One reading per site** (owner, 2026-10-05). A two-tank day on the same
 * reef read as the same site's water twice, one line under the other, which
 * looked like a mistake rather than two arrivals. The first dive's reading
 * stands for the site: it is the one the boat leaves the dock planning for.
 */
export function oneWindowPerSite<T extends { siteName: string }>(windows: readonly T[]): T[] {
  const seen = new Set<string>();
  return windows.filter((entry) => {
    if (seen.has(entry.siteName)) return false;
    seen.add(entry.siteName);
    return true;
  });
}
