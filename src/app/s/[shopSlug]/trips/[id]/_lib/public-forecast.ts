import { automatedForecastForDeparture, hasCrewPrediction } from "@/lib/sites/marine-forecast";
import type { AutomatedForecast, Shop, Trip } from "../_components/types";

/**
 * **What the trip page may say about the day's weather.** The crew's own read wins over the
 * automated outlook, which is started here and never awaited (`ConditionsLine` streams it in its
 * own `<Suspense>`).
 */
export function publicForecast(
  shop: Pick<Shop, "publicConditionsEnabled">,
  trip: Trip,
): { crewPrediction: boolean; automatedForecast: Promise<AutomatedForecast> } {
  const crewPrediction = hasCrewPrediction(trip);
  return {
    crewPrediction,
    automatedForecast:
      crewPrediction || !shop.publicConditionsEnabled
        ? Promise.resolve(null)
        : automatedForecastForDeparture(trip.diveSite, trip.startsAt),
  };
}
