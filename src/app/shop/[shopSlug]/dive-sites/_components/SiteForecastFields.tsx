import { ChoiceRow, controlClass, Field, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import {
  stationDistanceInUnit,
  stationLabel,
  type TideStationEcho,
} from "@/features/sites/tide-stations";
import type { StaffTranslator } from "@/i18n/staff-messages";
import type { DepthUnit } from "@/lib/sites/depth-units";
import { TIDE_PREFERENCES } from "@/lib/sites/tides";
import type { SiteFieldValues } from "./SiteFields";

/**
 * The forecast section's fields: the coordinates the forecast is read at, the NOAA tide station
 * (with what NOAA calls it, and the far-station prompt) and the tide the site dives best on.
 */
export function SiteForecastFields({
  t,
  depthUnit,
  values,
  tideStation,
}: {
  t: StaffTranslator;
  depthUnit: DepthUnit;
  values: SiteFieldValues | undefined;
  tideStation: TideStationEcho | null | undefined;
}) {
  // The first line is NOAA's own answer to the id, so a wrong one is legible as a wrong *place*;
  // the second is advice about a station implausibly far from the coordinates two fields up, worded
  // as what the distance costs on the water (eighty kilometres down a chain moves the predicted
  // turn by the better part of an hour).
  const stationFar = Boolean(tideStation?.far && tideStation.distanceKm !== null);
  const stationConfirmed = values?.tideStationConfirmed ?? false;
  const tideStationNote = tideStation ? (
    <>
      <span className="block">
        {t("diveSites.form.tideStationEcho", {
          id: tideStation.id,
          name: stationLabel(tideStation),
        })}
      </span>
      {stationFar && !stationConfirmed && tideStation.distanceKm !== null ? (
        <span className="mt-0.5 block font-medium text-warning-strong">
          {depthUnit === "feet"
            ? t("diveSites.form.tideStationFarMiles", {
                distance: stationDistanceInUnit(tideStation.distanceKm, depthUnit),
              })
            : t("diveSites.form.tideStationFarKm", {
                distance: stationDistanceInUnit(tideStation.distanceKm, depthUnit),
              })}
        </span>
      ) : null}
    </>
  ) : undefined;

  return (
    <>
      <FieldGrid columns={2} className="gap-y-5">
        <Field label={t("diveSites.form.latitudeLabel")} hint={t("diveSites.form.optionalHint")}>
          <input
            name="forecastLatitude"
            type="number"
            step="any"
            min={-90}
            max={90}
            defaultValue={values?.forecastLatitude ?? ""}
            className={controlClass}
          />
        </Field>
        <Field label={t("diveSites.form.longitudeLabel")} hint={t("diveSites.form.optionalHint")}>
          <input
            name="forecastLongitude"
            type="number"
            step="any"
            min={-180}
            max={180}
            defaultValue={values?.forecastLongitude ?? ""}
            className={controlClass}
          />
        </Field>
        {/* The tide is read at a NOAA station, never at the coordinates
          above — a reef is rarely a station — so the id is its own field,
          and its help carries the one link a staffer needs to find one.
          A blank id says nothing about the tide anywhere (ADR
          20260907-noaa-tide-predictions).

          The help is the field's description, under the box, with the
          station NOAA answered for beneath it: two sentences and a link
          are not a `hint`, the inline "(optional)" on the caption's line,
          where they stood "NOAA tide station" two lines above "Dives
          best" beside it (K-418). */}
        <Field
          label={t("diveSites.form.tideStationLabel")}
          description={
            <>
              <span className="block">
                {t.rich("diveSites.form.tideStationHint", {
                  link: (chunks) => (
                    <a
                      href="https://tidesandcurrents.noaa.gov/tide_predictions.html"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-primary hover:underline"
                    >
                      {chunks}
                    </a>
                  ),
                })}
              </span>
              {tideStationNote}
            </>
          }
          hint={t("diveSites.form.optionalHint")}
        >
          {/* No `pattern`: native constraint validation refuses the submit
            outright, in the browser's own words, and the form never
            reaches the refusal this repository already writes in both
            languages and puts on the field. */}
          <input
            name="tideStationId"
            inputMode="numeric"
            maxLength={7}
            defaultValue={values?.tideStationId ?? ""}
            className={controlClass}
          />
        </Field>
        <Field label={t("diveSites.form.tidePreferenceLabel")}>
          <Select
            name="tidePreference"
            defaultValue={values?.tidePreference ?? "any"}
            className={controlClass}
          >
            {TIDE_PREFERENCES.map((preference) => (
              <option key={preference} value={preference}>
                {t(`diveSites.form.tidePreference.${preference}`)}
              </option>
            ))}
          </Select>
        </Field>
      </FieldGrid>
      {stationFar ? (
        <ChoiceRow
          name="tideStationConfirmed"
          type="checkbox"
          defaultChecked={stationConfirmed}
          className="text-sm font-medium"
        >
          {t("diveSites.form.tideStationConfirmedCheckbox")}
        </ChoiceRow>
      ) : null}
    </>
  );
}
