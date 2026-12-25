// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { INSET_NOTE_CLASS } from "@/components/ui/card";
import { staffTranslator } from "@/i18n/staff-messages";
import type { AutomatedMarineForecast } from "@/lib/sites/marine-forecast";
import { aTrip } from "@/test/trip";
import {
  ConditionsOutlook,
  ConditionsOutlookOnceAnswered,
  ConditionsOutlookSlot,
  ConditionsSection,
} from "./ConditionsSection";
import type { Trip } from "./types";

const staff = staffTranslator("en-US");

afterEach(cleanup);

const noop = () => {};

const tripRow = (crewPrediction: Partial<Trip> = {}) =>
  aTrip({
    id: "trip-1",
    conditionsHold: false,
    conditionsSummary: null,
    conditionsUpdatedAt: null,
    waterTemperatureC: null,
    visibilityMeters: null,
    surfaceConditions: null,
    ...crewPrediction,
  });

const forecast = (parts: Partial<AutomatedMarineForecast> = {}): AutomatedMarineForecast => ({
  waterTemperatureC: 27,
  surface: { waveHeightMeters: 0.6, waveDirection: "se", wavePeriodSeconds: 5 },
  wind: null,
  current: null,
  sun: null,
  source: "Open-Meteo marine forecast",
  validAt: new Date("2026-08-27T12:00:00Z"),
  ...parts,
});

function renderSection(trip: Trip, automatedForecast: AutomatedMarineForecast | null) {
  render(
    <ConditionsSection
      saveAction={noop}
      clearAction={noop}
      trip={trip}
      locale="en-US"
      timezone="America/New_York"
      temperatureUnit="celsius"
      depthUnit="meters"
      outlook={
        <ConditionsOutlook
          locale="en-US"
          timezone="America/New_York"
          temperatureUnit="celsius"
          depthUnit="meters"
          automatedForecast={automatedForecast}
        />
      }
    />,
  );
}

/**
 * **The model's read is what the crew's own prediction is written against**, so it has to be
 * legible in both states.
 */
describe("ConditionsSection — the automated outlook", () => {
  it("shows the water temperature and the seas with no crew prediction published", () => {
    renderSection(tripRow(), forecast());

    expect(screen.getByText(staff("trips.conditions.automatedOutlookHeading"))).toBeInTheDocument();
    expect(screen.getByText("Water 27 °C")).toBeInTheDocument();
    // Significant wave height as the model publishes it, in the shop's unit —
    // a captain reads the number; the diver-facing page gets the band.
    expect(screen.getByText("Seas 0.6 m SE")).toBeInTheDocument();
  });

  it("still shows it once the crew have published their own read", () => {
    renderSection(tripRow({ waterTemperatureC: 24, surfaceConditions: "Choppy after lunch" }), {
      ...forecast(),
    });

    // The crew's own figures lead...
    expect(screen.getByText(/24 °C/)).toBeInTheDocument();
    // ...and the model's stay beside them, which is the only way to compare.
    expect(screen.getByText("Water 27 °C")).toBeInTheDocument();
    expect(screen.getByText("Seas 0.6 m SE")).toBeInTheDocument();
  });

  it("renders nothing when the model answered with nothing", () => {
    renderSection(tripRow(), forecast({ waterTemperatureC: null, surface: null }));

    expect(
      screen.queryByText(staff("trips.conditions.automatedOutlookHeading")),
    ).not.toBeInTheDocument();
  });

  it("renders nothing when there is no forecast at all", () => {
    renderSection(tripRow(), null);

    expect(
      screen.queryByText(staff("trips.conditions.automatedOutlookHeading")),
    ).not.toBeInTheDocument();
  });

  /**
   * **The outlook is the departure's inset note**: it was 12px all round at 12px type where every
   * other note on the trip is `px-3 py-2` at 14px.
   */
  it("sits in the note every departure panel draws", () => {
    renderSection(tripRow(), forecast());

    const heading = screen.getByText(staff("trips.conditions.automatedOutlookHeading"));
    expect(heading).toHaveClass("text-foreground");
    expect(heading.parentElement).toHaveClass(...INSET_NOTE_CLASS.split(" "));
    expect(heading.parentElement).not.toHaveClass("p-3", "text-xs");
  });
});

/**
 * **Whose water the tide line is**. The turn it names is a height turn rather than slack, so a
 * captain who knows the water applies their own site lag to it — and cannot without knowing the
 * station.
 */
describe("ConditionsSection — whose tide", () => {
  const TIDE = "Next high water at 1:19 PM; this departure reaches the site on the flood.";

  function renderTide(station: string | null) {
    render(
      <ConditionsSection
        saveAction={noop}
        clearAction={noop}
        trip={tripRow()}
        locale="en-US"
        timezone="America/New_York"
        temperatureUnit="celsius"
        depthUnit="meters"
        outlook={
          <ConditionsOutlook
            locale="en-US"
            timezone="America/New_York"
            temperatureUnit="celsius"
            depthUnit="meters"
            automatedForecast={null}
            tideLines={[{ site: "Molasses Reef", text: TIDE, station }]}
          />
        }
      />,
    );
  }

  it("names the station under the site's own sentence", () => {
    renderTide("Tide at Carysfort Reef, FL");

    expect(screen.getByText("Molasses Reef")).toBeInTheDocument();
    expect(screen.getByText(TIDE, { exact: false })).toBeInTheDocument();
    expect(screen.getByText("Tide at Carysfort Reef, FL")).toBeInTheDocument();
  });

  it("leaves the sentence exactly as it is when the lookup answered nothing", () => {
    renderTide(null);

    // The same strings queried positively above, so this absence is about the
    // station and not about a line that stopped rendering.
    expect(screen.getByText("Molasses Reef")).toBeInTheDocument();
    expect(screen.getByText(TIDE, { exact: false })).toBeInTheDocument();
    expect(screen.queryByText(/Carysfort/)).not.toBeInTheDocument();
  });
});

/**
 * **The page streams the outlook in**: it hands the slot the provider calls still in flight, and
 * the slot renders the same outlook once both have answered.
 */
describe("ConditionsOutlookSlot", () => {
  it("holds the outlook inside its own Suspense boundary", () => {
    const element = ConditionsOutlookSlot({
      locale: "en-US",
      timezone: "America/New_York",
      temperatureUnit: "celsius",
      depthUnit: "meters",
      automatedForecast: new Promise(() => {}),
      tideLines: new Promise(() => {}),
    });

    expect(element.type).toBe(Suspense);
  });

  it("renders the outlook and the tide once the provider calls answer", async () => {
    const element = await ConditionsOutlookOnceAnswered({
      locale: "en-US",
      timezone: "America/New_York",
      temperatureUnit: "celsius",
      depthUnit: "meters",
      automatedForecast: Promise.resolve(forecast()),
      tideLines: Promise.resolve([{ site: "Molasses Reef", text: "Slack at noon." }]),
    });
    render(element);

    expect(screen.getByText("Water 27 °C")).toBeInTheDocument();
    expect(screen.getByText("Molasses Reef")).toBeInTheDocument();
  });
});

describe("ConditionsSection: the crew's published read", () => {
  it("says the facts, the sentence and when, with a way back to the forecast", () => {
    renderSection(
      tripRow({
        waterTemperatureC: 27,
        visibilityMeters: 18,
        surfaceConditions: "Light chop",
        conditionsSummary: "Easy drift on both sites",
        conditionsUpdatedAt: new Date("2026-08-27T12:00:00Z"),
      }),
      null,
    );
    const t = staffTranslator("en-US");
    const facts = screen.getByText(/Light chop/);
    expect(facts).toHaveTextContent(/^27 °C · .*18 m.* · Light chop$/);
    expect(screen.getAllByText("Easy drift on both sites")[0]).toBeVisible();
    expect(screen.getByText(/Aug 27/)).toBeVisible();
    expect(
      screen.getByRole("button", { name: t("trips.conditions.returnToAutomated") }),
    ).toBeVisible();
    expect(document.querySelector('[name="waterTemperature"]')).toHaveValue(27);
    expect(document.querySelector('[name="visibility"]')).toHaveValue(18);
    cleanup();
    renderSection(tripRow(), null);
    expect(screen.getByText(t("trips.conditions.description"))).toBeVisible();
    expect(
      screen.queryByRole("button", { name: t("trips.conditions.returnToAutomated") }),
    ).toBeNull();
  });
});
