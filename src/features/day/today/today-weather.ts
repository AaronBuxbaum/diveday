import type { AppDb } from "@/db/client";
import type { HorizonReadinessEvidence } from "@/features/boarding/blockers";
import { plannedSitesByTrip } from "@/features/trips/trip-planned-sites";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { highWindAlertDetailText, openTripActionText } from "@/i18n/today-labels";
import type { Role } from "@/lib/accounts/authz";
import { READINESS_BLOCKERS } from "@/lib/boarding/readiness";
import {
  type AutomatedMarineForecast,
  fetchAutomatedMarineForecast,
  isHighWind,
  shouldShowAutomatedForecast,
} from "@/lib/sites/marine-forecast";
import { filterActionsForRoles, type TodayAction } from "./today";
import type { DepartureTrip } from "./today-departure-summaries";
import { at } from "./today-shared";

/** The marine forecast per in-window departure that would show one; one provider request per distinct site through `fetchAutomatedMarineForecast`'s cache. Unanswerable sites map to null. */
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
    if (trip.rosterSize <= 0 || !shouldShowAutomatedForecast(trip.startsAt, now)) return [];
    // A two-site morning is as windy as its windier site.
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

export function siteLine(sites: readonly { name: string }[] | undefined): string | null {
  return sites && sites.length > 0 ? sites.map((site) => site.name).join(", ") : null;
}

/** Blocked seats in the window that owe money (`blockedDiverActions` raises a payment row from no other). */
export function owingSeatIds(
  trips: readonly DepartureTrip[],
  readinessByTrip: HorizonReadinessEvidence["readinessByTrip"],
): string[] {
  return trips.flatMap((trip) =>
    (readinessByTrip.get(trip.id) ?? [])
      .filter(
        (row) =>
          row.readiness.status === "blocked" &&
          row.readiness.blockers.some(
            (blocker) => READINESS_BLOCKERS[blocker.code].category === "payment",
          ),
      )
      .map((row) => row.booking.id),
  );
}

/** Off the critical path: the forecast is outbound with four-second timeouts, so these rows stream under their own `<Suspense>`. Role-filtered; never rejects. */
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
