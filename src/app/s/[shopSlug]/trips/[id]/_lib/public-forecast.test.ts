import { beforeEach, describe, expect, it, vi } from "vitest";
import { aTrip } from "@/test/trip";
import type { Trip } from "../_components/types";

const outlook = vi.hoisted(() => vi.fn());
vi.mock("@/lib/sites/marine-forecast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sites/marine-forecast")>()),
  automatedForecastForDeparture: outlook,
}));

const { publicForecast } = await import("./public-forecast");

const site = { forecastLatitude: 25, forecastLongitude: -80 };
const tripWith = (read: Partial<Trip>) =>
  aTrip({
    conditionsSummary: null,
    waterTemperatureC: null,
    visibilityMeters: null,
    surfaceConditions: null,
    diveSite: site,
    startsAt: new Date("2026-11-01T13:00:00Z"),
    ...read,
  });

beforeEach(() => {
  outlook.mockReset();
  outlook.mockResolvedValue({ waterTemperatureC: 26 });
});

describe("publicForecast", () => {
  it("shows the crew's read and asks for no outlook when the crew wrote one", async () => {
    const forecast = publicForecast(
      { publicConditionsEnabled: true },
      tripWith({ conditionsSummary: "Flat calm" }),
    );
    expect(forecast.crewPrediction).toBe(true);
    expect(await forecast.automatedForecast).toBeNull();
    expect(outlook).not.toHaveBeenCalled();
  });

  it("asks for the outlook when the crew wrote nothing", async () => {
    const forecast = publicForecast({ publicConditionsEnabled: true }, tripWith({}));
    expect(forecast.crewPrediction).toBe(false);
    expect(await forecast.automatedForecast).toEqual({ waterTemperatureC: 26 });
  });

  it("keeps the crew's read while public conditions are off, for the diver who booked", async () => {
    // Review 2026-10-23, item 1: the switch hides the automated outlook; the
    // crew's own read is what /ready and a hold notice point a diver at.
    const forecast = publicForecast(
      { publicConditionsEnabled: false },
      tripWith({ conditionsSummary: "Flat calm", waterTemperatureC: 27 }),
    );
    expect(forecast.crewPrediction).toBe(true);
    expect(await forecast.automatedForecast).toBeNull();
    expect(outlook).not.toHaveBeenCalled();
  });

  it("never asks for the outlook while public conditions are off", async () => {
    const forecast = publicForecast({ publicConditionsEnabled: false }, tripWith({}));
    expect(forecast.crewPrediction).toBe(false);
    expect(await forecast.automatedForecast).toBeNull();
    expect(outlook).not.toHaveBeenCalled();
  });
});
