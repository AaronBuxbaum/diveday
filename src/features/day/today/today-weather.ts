import type { AppDb } from "@/db/client";
import { trips } from "@/db/schema";
import type { HorizonReadinessEvidence } from "@/features/boarding/blockers";
import { plannedSitesByTrip } from "@/features/trips/trip-planned-sites";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { highWindAlertDetailText, openTripActionText } from "@/i18n/today-labels";
import type { Role } from "@/lib/authz";
import {
  type AutomatedMarineForecast,
  fetchAutomatedMarineForecast,
  isHighWind,
  shouldShowAutomatedForecast,
} from "@/lib/marine-forecast";
import { BLOCKER_CATEGORY } from "@/lib/readiness";
import { filterActionsForRoles, type TodayAction } from "./today";
import type { DepartureTrip } from "./today-departure-summaries";
import { at } from "./today-shared";

/**
 * The automated marine forecast for each in-window departure that would show
 * one — booked, inside the provider's ten-day window, at a site with a forecast
 * point — keyed by trip. Every lookup starts at once; departures to one site
 * share one provider request through `fetchAutomatedMarineForecast`'s cache,
 * so this is one request per distinct site, never one per trip in series. A
 * site the provider cannot answer for maps to null, as it always did.
 */
export async function forecastsForDepartures(
  db: AppDb,
  trips: readonly DepartureTrip[],
  now: Date,
): Promise<Map<string, AutomatedMarineForecast | null>> {
  const plannedSites = await plannedSitesByTrip(
    db,
    trips.map((trip) => trip.id),
  );
  const wanted = trips.flatMap((trip) => {
    if (trip.booked <= 0 || !shouldShowAutomatedForecast(trip.startsAt, now)) return [];
    // Every planned site with a forecast point, not only the first dive's: a
    // two-site morning is as windy as its windier site.
    return (plannedSites.get(trip.id) ?? []).flatMap((site) =>
      site.forecastLatitude === null || site.forecastLongitude === null
        ? []
        : [
            {
              tripId: trip.id,
              point: { latitude: site.forecastLatitude, longitude: site.forecastLongitude },
              startsAt: trip.startsAt,
            },
          ],
    );
  });
  const forecasts = await Promise.all(
    wanted.map((entry) => fetchAutomatedMarineForecast(entry.point, entry.startsAt)),
  );
  const byTrip = new Map<string, AutomatedMarineForecast | null>();
  wanted.forEach((entry, index) => {
    const forecast = forecasts[index] ?? null;
    const kept = byTrip.get(entry.tripId) ?? null;
    byTrip.set(entry.tripId, windier(kept, forecast));
  });
  return byTrip;
}

/** The forecast with the harder wind (gusts, else speed); a missing one yields to a present one. */
function windier(
  a: AutomatedMarineForecast | null,
  b: AutomatedMarineForecast | null,
): AutomatedMarineForecast | null {
  if (!a?.wind) return b ?? a;
  if (!b?.wind) return a;
  const force = (wind: NonNullable<AutomatedMarineForecast["wind"]>) =>
    wind.gustsKnots ?? wind.speedKnots;
  return force(b.wind) > force(a.wind) ? b : a;
}

/** The departure card's site line: every planned site, once, in dive order. */
export function siteLine(sites: readonly { name: string }[] | undefined): string | null {
  return sites && sites.length > 0 ? sites.map((site) => site.name).join(", ") : null;
}

/**
 * Every seat a payment row could be about: a blocked one in the window that
 * owes money (`blockedDiverActions` raises a payment row from no other).
 */
export function owingSeatIds(
  trips: readonly DepartureTrip[],
  readinessByTrip: HorizonReadinessEvidence["readinessByTrip"],
): string[] {
  return trips.flatMap((trip) =>
    (readinessByTrip.get(trip.id) ?? [])
      .filter(
        (row) =>
          row.readiness.status === "blocked" &&
          row.readiness.blockers.some((blocker) => BLOCKER_CATEGORY[blocker.code] === "payment"),
      )
      .map((row) => row.booking.id),
  );
}

/**
 * **The high-wind rows, off the page's critical path** (code review
 * 2026-10-11, item 1). The forecast is the one read on Today that is not the
 * database: two outbound requests with four-second timeouts and a cache that
 * lives as long as one lambda. The queue used to await it inside its wave, so a
 * cold lambda held the shop's most-opened page for as long as Open-Meteo took.
 *
 * Now the queue returns these rows as a promise beside its answer, and the page
 * streams them under their own `<Suspense>` (`DaySpine`'s `highWind`), the way
 * both trip pages stream their conditions line. Filtered for the reader's
 * roles like every other row, and never rejected: a provider that fails
 * answers null per site, which raises no row, as it always did.
 */
export async function highWindActions(
  trips: readonly DepartureTrip[],
  forecastsByTrip: Promise<Map<string, AutomatedMarineForecast | null>>,
  context: {
    shopSlug: string;
    timeZone: string;
    locale: string;
    t: StaffTranslator;
    roles: readonly Role[] | undefined;
  },
): Promise<TodayAction[]> {
  const forecasts = await forecastsByTrip.catch(
    () => new Map<string, AutomatedMarineForecast | null>(),
  );
  const { shopSlug, timeZone, locale, t } = context;
  const rows: TodayAction[] = [];
  for (const trip of trips) {
    const forecast = forecasts.get(trip.id) ?? null;
    if (!forecast?.wind || !isHighWind(forecast.wind)) continue;
    const when = at(trip.startsAt, timeZone, locale);
    rows.push({
      id: `high-wind:${trip.id}`,
      kind: "high_wind_alert",
      urgency: "now",
      subject: trip.title,
      context: when,
      departure: { tripId: trip.id, label: `${trip.title} · ${when}` },
      aboutDeparture: true,
      detail: highWindAlertDetailText(
        t,
        forecast.wind.speedKnots,
        forecast.wind.gustsKnots,
        forecast.wind.direction ? forecast.wind.direction.toUpperCase() : null,
      ),
      actionLabel: openTripActionText(t),
      href: `/shop/${shopSlug}/trips/${trip.id}`,
      dueAt: trip.startsAt,
    });
  }
  return filterActionsForRoles(rows, context.roles);
}
