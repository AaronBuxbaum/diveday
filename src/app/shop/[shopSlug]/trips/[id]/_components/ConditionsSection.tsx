import { type ReactNode, Suspense } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { INSET_NOTE_CLASS } from "@/components/ui/card";
import { controlClass, Field, FieldGrid, FormStatus, textareaClassFor } from "@/components/ui/form";
import { compassText } from "@/i18n/compass-labels";
import { staffTranslator } from "@/i18n/staff-messages";
import type { FormNotice } from "@/lib/platform/staff-notices";
import {
  type DepthUnit,
  depthInUnit,
  maxEnteredVisibility,
  waveHeightInUnit,
} from "@/lib/sites/depth-units";
import { type AutomatedMarineForecast, hasCrewPrediction } from "@/lib/sites/marine-forecast";
import {
  maxEnteredTemperature,
  minEnteredTemperature,
  type TemperatureUnit,
  temperatureInUnit,
} from "@/lib/sites/temperature-units";
import { formatDateTimeTz, formatTime } from "@/lib/time/format";
import type { Trip } from "./types";

export function ConditionsSection({
  saveAction,
  status,
  clearAction,
  trip,
  locale,
  timezone,
  temperatureUnit,
  depthUnit,
  outlook,
}: {
  saveAction: (formData: FormData) => void;
  /** This form's own outcome, rendered beside its Publish button. */
  status?: FormNotice;
  clearAction: () => void;
  trip: Trip;
  locale: string;
  /** The shop's zone — when the publish time is read back, it reads in it. */
  timezone: string;
  /** The shop's own units — the crew type in these; storage stays Celsius and metres. */
  temperatureUnit: TemperatureUnit;
  depthUnit: DepthUnit;
  /**
   * The automated outlook and the tide (`ConditionsOutlook`), streamed in by
   * the page inside its own `<Suspense>` so the provider calls behind them
   * never hold the page.
   */
  outlook?: ReactNode;
}) {
  const t = staffTranslator(locale);
  // The unit belongs in the label, not as a hint beside it: a crew member
  // reading a bare "Water temp" types whichever unit they think in, and a 27
  // meant as °F would reach every diver's night-before brief as an 81°F day.
  const temperatureUnitLabel = t(
    temperatureUnit === "fahrenheit"
      ? "shared.temperature.fahrenheit"
      : "shared.temperature.celsius",
  );
  const depthUnitLabel = t(depthUnit === "feet" ? "shared.depth.feet" : "shared.depth.meters");
  const published = hasCrewPrediction(trip);
  // The published read, said back as facts — what a crew member checks at a
  // glance without opening the form. Each piece renders only when recorded.
  const publishedFacts = [
    trip.waterTemperatureC !== null
      ? `${temperatureInUnit(trip.waterTemperatureC, temperatureUnit)} ${temperatureUnitLabel}`
      : null,
    // "18 m" alone carries a unit but no subject — an operational read names
    // what the figure measures (principle 6).
    trip.visibilityMeters !== null
      ? t("trips.conditions.visibilityFact", {
          value: `${depthInUnit(trip.visibilityMeters, depthUnit)} ${depthUnitLabel}`,
        })
      : null,
    trip.surfaceConditions,
  ].filter((part): part is string => Boolean(part));
  return (
    /* The About row above is the heading and the disclosure control, and its
       value is the crew's own read — including the hold, which used to be
       restated here in warning ink one line below the row that already said it
       (`TripAboutSection`, design review 2026-09-17). What is left is what the
       row's one line cannot hold: when it was published,
       the model's own outlook and the tide. */
    <div className="pt-1">
      {published ? (
        <div className="text-sm text-muted">
          {/* No bold lead-in label: it restated the heading one line up at
              equal weight (design/principles.md #9) — the "Published …"
              timestamp below already says this is the published read. The
              facts line carries the ink instead. */}
          <p className="font-medium text-foreground">{publishedFacts.join(" · ")}</p>
          {trip.conditionsSummary ? <p className="mt-1">{trip.conditionsSummary}</p> : null}
          {/* An operational read must never look fresher than it is (design
              principle 4's safety carve-out) — the publish time rides with
              the facts, in the shop's own zone. */}
          {trip.conditionsUpdatedAt ? (
            <p className="mt-1">
              {t("trips.conditions.publishedAt", {
                date: formatDateTimeTz(trip.conditionsUpdatedAt, locale, timezone),
              })}
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-muted">{t("trips.conditions.description")}</p>
      )}
      {/* The model's read and the tide: a slot, because both come from a
          provider outside DiveDay and the page streams them in rather than
          holding the form behind them (`ConditionsOutlook` below). */}
      {outlook}
      <form action={saveAction} className="mt-3 flex flex-col gap-5">
        <label className="flex min-h-11 max-w-2xl items-start gap-3 rounded-lg border border-warning/40 bg-warning/10 p-3">
          <input
            id="conditions-hold"
            type="checkbox"
            name="conditionsHold"
            defaultChecked={trip.conditionsHold}
            className="mt-1 size-5"
          />
          <span>
            <span className="font-semibold">{t("trips.conditions.holdLabel")}</span>
            <span className="mt-0.5 block text-sm text-muted">
              {t("trips.conditions.holdDescription")}
            </span>
          </span>
        </label>
        <FieldGrid columns={1} className="max-w-2xl">
          <Field label={t("trips.conditions.overviewLabel")} hint={t("trips.details.optionalHint")}>
            <textarea
              name="conditionsSummary"
              rows={2}
              maxLength={600}
              defaultValue={trip.conditionsSummary ?? ""}
              placeholder={t("trips.conditions.overviewPlaceholder")}
              className={textareaClassFor(2)}
            />
          </Field>
        </FieldGrid>
        <FieldGrid columns={3}>
          <Field
            label={t("trips.conditions.waterTempLabel", { unit: temperatureUnitLabel })}
            hint={t("trips.details.optionalHint")}
          >
            <input
              name="waterTemperature"
              type="number"
              min={minEnteredTemperature(temperatureUnit)}
              max={maxEnteredTemperature(temperatureUnit)}
              defaultValue={
                trip.waterTemperatureC === null
                  ? ""
                  : temperatureInUnit(trip.waterTemperatureC, temperatureUnit)
              }
              className={controlClass}
            />
          </Field>
          <Field
            label={t("trips.conditions.visibilityLabel", { unit: depthUnitLabel })}
            hint={t("trips.details.optionalHint")}
          >
            <input
              name="visibility"
              type="number"
              min={0}
              max={maxEnteredVisibility(depthUnit)}
              defaultValue={
                trip.visibilityMeters === null ? "" : depthInUnit(trip.visibilityMeters, depthUnit)
              }
              className={controlClass}
            />
          </Field>
          <Field
            label={t("trips.conditions.surfaceNotesLabel")}
            hint={t("trips.details.optionalHint")}
          >
            <input
              name="surfaceConditions"
              maxLength={300}
              defaultValue={trip.surfaceConditions ?? ""}
              placeholder={t("trips.conditions.surfaceNotesPlaceholder")}
              className={controlClass}
            />
          </Field>
        </FieldGrid>
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel={t("trips.conditions.publishing")} className={buttonClass()}>
            {t("trips.conditions.publish")}
          </SubmitButton>
          <FormStatus tone={status?.tone}>{status?.text}</FormStatus>
        </div>
      </form>
      {published ? (
        <form action={clearAction} className="mt-1">
          {/* The rare escape hatch, not a second action of equal weight:
                link-weight beside the section's one primary (principle 8). */}
          <SubmitButton
            pendingLabel={t("trips.conditions.clearing")}
            className={buttonClass({ variant: "link" })}
          >
            {t("trips.conditions.returnToAutomated")}
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}

/**
 * **The model's read and the tide** beside the crew's conditions form. Both
 * come from providers outside DiveDay (Open-Meteo, NOAA) with a four-second
 * bound each, so the trip page renders this inside its own `<Suspense>` and
 * the form, the roster and everything else paint without waiting on them
 * (code review 2026-10-10, item 1). Informs; gates nothing.
 */
export function ConditionsOutlook({
  locale,
  timezone,
  temperatureUnit,
  depthUnit,
  automatedForecast,
  tideLines,
}: {
  locale: string;
  /** The shop's zone — sunrise and sunset read in it. */
  timezone: string;
  temperatureUnit: TemperatureUnit;
  depthUnit: DepthUnit;
  automatedForecast?: AutomatedMarineForecast | null;
  /**
   * The tide at each stationed site, already worded in the reader's language
   * with the time in the shop's zone (`src/i18n/tide-labels.ts`). Empty for
   * a departure whose sites name no NOAA station, which is most of them.
   *
   * `station` is whose water it is, already worded — absent when the station
   * lookup answered nothing, which leaves the sentence exactly as it was
   * (issue #1732).
   */
  tideLines?: { site: string; text: string; station?: string | null }[];
}) {
  const t = staffTranslator(locale);
  const temperatureUnitLabel = t(
    temperatureUnit === "fahrenheit"
      ? "shared.temperature.fahrenheit"
      : "shared.temperature.celsius",
  );
  const depthUnitLabel = t(depthUnit === "feet" ? "shared.depth.feet" : "shared.depth.meters");
  /**
   * Whether the marine model said anything at all. Every reading it can carry,
   * not the three it used to be asked about — a forecast holding only water
   * temperature is still a forecast.
   */
  const hasAutomatedOutlook = Boolean(
    automatedForecast &&
      (automatedForecast.waterTemperatureC !== null ||
        automatedForecast.surface ||
        automatedForecast.wind ||
        automatedForecast.current ||
        automatedForecast.sun),
  );
  return (
    <>
      {/* **The model's read, whether or not the crew has published theirs.**
          This block used to render only when the forecast carried wind,
          current or sun — so a model answering with the two readings the crew
          themselves record, water temperature and the sea surface, rendered
          nothing at all. It is also the half a crew most wants beside their
          own: publishing a prediction never used to hide this, but there was
          nothing here to compare a published water temp against. Both
          readings now show, on both states. */}
      {hasAutomatedOutlook ? (
        <div className={`mt-3 ${INSET_NOTE_CLASS}`}>
          <p className="font-medium text-foreground">
            {t("trips.conditions.automatedOutlookHeading")}
          </p>
          <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
            {automatedForecast?.waterTemperatureC !== null &&
            automatedForecast?.waterTemperatureC !== undefined ? (
              <span>
                {t("trips.conditions.automatedWater", {
                  value: `${temperatureInUnit(automatedForecast.waterTemperatureC, temperatureUnit)} ${temperatureUnitLabel}`,
                })}
              </span>
            ) : null}
            {automatedForecast?.surface ? (
              // Significant wave height as the model publishes it, in the
              // shop's own depth unit. The diver-facing page turns this into a
              // band ("light chop") on purpose — a captain reads the number,
              // and this is the captain's page.
              //
              // `waveHeightInUnit`, never `depthInUnit`: that one rounds to
              // whole units because a site's maximum depth is a briefing
              // figure, and every ordinary day on a reef boat is under a metre
              // — it would render flat calm, pleasant and rough as 0, 1 and 1.
              <span>
                {t("trips.conditions.automatedSeas", {
                  height: `${waveHeightInUnit(automatedForecast.surface.waveHeightMeters, depthUnit)} ${depthUnitLabel}`,
                  direction: compassText(t, automatedForecast.surface.waveDirection),
                })}
              </span>
            ) : null}
            {automatedForecast?.wind ? (
              <span>
                {t("trips.conditions.automatedWind", {
                  speed: automatedForecast.wind.speedKnots,
                  direction: compassText(t, automatedForecast.wind.direction),
                  gusts: automatedForecast.wind.gustsKnots ?? 0,
                  hasGusts:
                    automatedForecast.wind.gustsKnots !== null &&
                    automatedForecast.wind.gustsKnots > automatedForecast.wind.speedKnots
                      ? "yes"
                      : "no",
                })}
              </span>
            ) : null}
            {automatedForecast?.current ? (
              <span>
                {t("trips.conditions.automatedCurrent", {
                  velocity: automatedForecast.current.velocityKnots,
                  direction: compassText(t, automatedForecast.current.direction),
                })}
              </span>
            ) : null}
            {automatedForecast?.sun?.sunrise && automatedForecast.sun?.sunset ? (
              <span>
                {t("trips.conditions.automatedSun", {
                  sunrise: formatTime(automatedForecast.sun.sunrise, locale, timezone),
                  sunset: formatTime(automatedForecast.sun.sunset, locale, timezone),
                })}
              </span>
            ) : null}
          </div>
        </div>
      ) : null}
      {/* The tide, one line per stationed site, beside the model's read rather
          than inside it: it comes from a different source (NOAA's table, not
          the forecast) and it is here whether or not the crew has published
          (ADR 20260907-noaa-tide-predictions). Informs; gates nothing. */}
      {tideLines && tideLines.length > 0 ? (
        <ul className="mt-3 space-y-1 text-sm text-muted">
          {tideLines.map((line) => (
            <li key={`${line.site}-${line.text}`}>
              <span className="font-medium text-foreground">{line.site}</span>
              <span aria-hidden="true"> · </span>
              {line.text}
              {/* Whose water, after the sentence rather than before it: the
                  turn is what a crew acts on and the station is what lets a
                  captain who knows the water agree with it. Absent when the
                  lookup answered nothing (issue #1732). */}
              {line.station ? <span className="block text-xs">{line.station}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}

type ConditionsOutlookSlotProps = Omit<
  Parameters<typeof ConditionsOutlook>[0],
  "automatedForecast" | "tideLines"
> & {
  automatedForecast: Promise<AutomatedMarineForecast | null>;
  tideLines: Promise<{ site: string; text: string; station?: string | null }[]>;
};

/**
 * {@link ConditionsOutlook} behind its own `<Suspense>`: the page hands it the provider calls
 * still in flight, and nothing else on the page waits for them (code review 2026-10-10, item 1).
 */
export function ConditionsOutlookSlot(props: ConditionsOutlookSlotProps) {
  return (
    <Suspense fallback={null}>
      <ConditionsOutlookOnceAnswered {...props} />
    </Suspense>
  );
}

/** {@link ConditionsOutlook}, once the page's provider calls have answered. */
export async function ConditionsOutlookOnceAnswered({
  automatedForecast,
  tideLines,
  ...rest
}: ConditionsOutlookSlotProps) {
  const [forecast, lines] = await Promise.all([automatedForecast, tideLines]);
  return <ConditionsOutlook {...rest} automatedForecast={forecast} tideLines={lines} />;
}
