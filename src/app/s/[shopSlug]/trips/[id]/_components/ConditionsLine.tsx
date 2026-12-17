import { Suspense } from "react";
import { ledgerRowRoomClass } from "@/components/ui/ledger";
import { conditionReadings } from "@/i18n/condition-labels";
import { diverTranslator } from "@/i18n/messages";
import type { ReaderUnits } from "@/i18n/reader-units";
import { seaStateText, windText } from "@/i18n/unit-labels";
import { seaStateReading, windReading } from "@/lib/sites/marine-forecast";
import { temperatureUnitFor } from "@/lib/sites/temperature-units";
import { formatDateTimeTz } from "@/lib/time/format";
import type { AutomatedForecast, Shop, Trip } from "./types";

/**
 * **One line of "what the day is like", between the pitch and the ask.**
 *
 * ADR 20260827-the-divers-thread, decision 2: the trip page sells, then closes
 * — hero, pitch, one-line requirement, then the form, terminal. This is the
 * last beat of the pitch, and it is a *line* rather than a section because it
 * used to be four sunken tiles in a `<dl>` under an eyebrow heading, sitting
 * **below** the booking form where only a diver who had already bought would
 * ever scroll to it. Four boxes of numbers weigh the same as the purchase; one
 * line of them answers "is this my day?" on the way past.
 *
 * What it drops, deliberately: the exposure-suit advice under the water
 * temperature and the sea-state detail sentence. Both are *preparation*, and
 * preparation moved to the thread with `PackingSection` — which still renders
 * them, on `/ready`, for the diver who is now packing a bag.
 *
 * What it keeps verbatim: **the Open-Meteo credit, with its link.** Their
 * license (open-meteo.com/en/license) requires attribution *with* a link back,
 * so the automated path always carries it. A crew's own prediction is the
 * shop's own reading and needs no credit; a departure with neither forecast
 * still renders this line for the languages aboard.
 */
export function ConditionsLine({
  automatedForecast,
  ...rest
}: Omit<ConditionsLineProps, "automatedForecast"> & {
  /**
   * The outlook, or the provider call still on its way. A promise streams in
   * inside its own `<Suspense>`, holding the line the page already knows (the
   * crew's read, the languages aboard) until it answers, so a slow Open-Meteo
   * never holds the booking form.
   */
  automatedForecast: AutomatedForecast | Promise<AutomatedForecast>;
}) {
  if (!(automatedForecast instanceof Promise)) {
    return <ConditionsLineView {...rest} automatedForecast={automatedForecast} />;
  }
  return (
    <Suspense fallback={<ConditionsLineView {...rest} automatedForecast={null} />}>
      <ConditionsLineOnceAnswered {...rest} automatedForecast={automatedForecast} />
    </Suspense>
  );
}

async function ConditionsLineOnceAnswered({
  automatedForecast,
  ...rest
}: Omit<ConditionsLineProps, "automatedForecast"> & {
  automatedForecast: Promise<AutomatedForecast>;
}) {
  return <ConditionsLineView {...rest} automatedForecast={await automatedForecast} />;
}

type ConditionsLineProps = {
  shop: Shop;
  trip: Trip;
  crewPrediction: boolean;
  automatedForecast: AutomatedForecast;
  /**
   * The languages aboard, already formatted into the reader's own list
   * grammar by the page. Null when the crew have declared none.
   *
   * Crew *names* are still not here, and for the same reason:
   * `tripCrewSpokenLanguages` is an aggregate on purpose — "it names no crew
   * member and makes no promise about a particular guide" — and this line is
   * about conditions.
   *
   * The disclosure decision this used to defer has since been made, and it was
   * made as a *consent* rather than as a layout choice:
   * `TripCrewLine` above renders the crew who switched
   * `crew_public_consent_at` on for themselves, and nobody else. This line is
   * unchanged by it — a shop whose staff have consented to nothing still says
   * what languages are aboard.
   */
  crewLanguages: string | null;
  locale: string;
  /** The reader's own units, added after the shop's when they differ. */
  readerUnits?: ReaderUnits;
  /** On paper the credit's link back is its address in words: nothing on a sheet taps. */
  paper?: boolean;
};

function ConditionsLineView({
  shop,
  trip,
  crewPrediction,
  automatedForecast,
  crewLanguages,
  locale,
  readerUnits,
  paper = false,
}: ConditionsLineProps) {
  const t = diverTranslator(locale);
  // Stored metric, displayed in the shop's own units (src/lib/sites/depth-units.ts,
  // src/lib/sites/temperature-units.ts): a Florida shop set to feet was still being shown "24°C"
  // and "12 m" on its own diver-facing trip page.
  const depthUnit = shop.depthUnit;
  const temperatureUnit = temperatureUnitFor(shop);
  const hasForecast = crewPrediction || Boolean(automatedForecast);
  const waterTemperatureC = !hasForecast
    ? null
    : crewPrediction
      ? trip.waterTemperatureC
      : (automatedForecast?.waterTemperatureC ?? null);
  // Two different things share this line.
  const seaState = crewPrediction ? null : seaStateReading(automatedForecast?.surface ?? null);
  const windState = crewPrediction ? null : windReading(automatedForecast?.wind ?? null);
  const wind = windState ? windText(t, windState) : null;
  const surfaceText: string | null = crewPrediction
    ? trip.surfaceConditions
    : seaState
      ? seaStateText(t, seaState).label
      : null;
  // Only the crew ever records underwater visibility — the marine model has no
  // such reading (see `AutomatedMarineForecast`).
  const visibilityMeters = crewPrediction ? trip.visibilityMeters : null;

  const parts = [
    ...conditionReadings(
      t,
      { waterTemperatureC, visibilityMeters, surfaceText },
      { depth: depthUnit, temperature: temperatureUnit, reader: readerUnits },
    ),
    wind?.label ?? null,
    crewLanguages ? t("trip.conditionsLanguages", { languages: crewLanguages }) : null,
  ].filter((part): part is string => Boolean(part));
  if (parts.length === 0 && !(crewPrediction && trip.conditionsSummary)) return null;

  return (
    // The ledger's room: its rule ends where the day's rows' rules end, and its words stay on the
    // column.
    <section
      data-trip-conditions
      className={paper ? undefined : `border-t border-border pt-4 ${ledgerRowRoomClass}`}
    >
      {paper && parts.length > 0 ? (
        <p className="text-sm">{parts.join(" · ")}</p>
      ) : parts.length > 0 ? (
        // **A wrap never strands a "·"**.
        <p className="overflow-x-clip text-sm text-muted">
          <span className="-ms-3 flex flex-wrap items-baseline gap-x-2">
            {parts.map((part) => (
              <span key={part} className="inline-flex items-baseline gap-x-2">
                <span aria-hidden="true" className="w-1 text-center">
                  ·
                </span>
                <span>{part}</span>
              </span>
            ))}
          </span>
        </p>
      ) : null}
      {crewPrediction && trip.conditionsSummary ? (
        <p className="mt-2 text-sm text-muted">{trip.conditionsSummary}</p>
      ) : null}
      {crewPrediction ? (
        <p className="mt-2 text-xs text-muted">
          {t("trip.forecastCrewNote")}{" "}
          {trip.conditionsUpdatedAt
            ? t("trip.forecastUpdated", {
                // `formatDateTimeTz`, not a bare `toLocaleString`: that one's default field set
                // carries **seconds**, so this line read "Updated 8/22/2026, 10:33:06 AM EDT" to a
                // diver deciding what to pack.
                when: formatDateTimeTz(trip.conditionsUpdatedAt, locale, shop.timezone),
              })
            : t("trip.forecastUpdateUnavailable")}
        </p>
      ) : automatedForecast ? (
        // The credit stays a link — Open-Meteo's license requires attribution
        // *with* a link back, not the name in plain text — and beside it the one
        // thing nothing else on the page says: the crew make the final call.
        <p className="mt-2 text-xs text-muted">
          {t("trip.forecastCrewCall")} {t("trip.forecastCreditPrefix")}{" "}
          {paper ? (
            "Open-Meteo (open-meteo.com)"
          ) : (
            <a
              href="https://open-meteo.com/"
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-primary hover:underline"
            >
              Open-Meteo
            </a>
          )}
        </p>
      ) : null}
    </section>
  );
}
