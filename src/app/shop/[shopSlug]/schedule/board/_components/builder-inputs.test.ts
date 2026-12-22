import { describe, expect, it } from "vitest";
import { MAX_TRIP_DAYS, MIN_TRIP_DAYS } from "@/lib/trips/trip-days";
import { builderPriceInput, builderReader, scheduleBuilderMore } from "./builder-inputs";

describe("scheduleBuilderMore", () => {
  it("carries the domain's day bounds and the locale's weekday names", () => {
    const more = scheduleBuilderMore("en-US");
    expect(more.minDays).toBe(MIN_TRIP_DAYS);
    expect(more.maxDays).toBe(MAX_TRIP_DAYS);
    expect(more.weekdayNames).toHaveLength(7);
  });
});

describe("builderReader", () => {
  it.each([
    ["en-US", "ET"],
    ["es-ES", "hora de Nueva York"],
  ])("names the zone in %s as %s, never by its id", (locale, label) => {
    expect(builderReader(locale, "America/New_York").timeZoneLabel).toBe(label);
  });
});

describe("builderPriceInput", () => {
  it("takes cents in a two-decimal currency", () => {
    const input = builderPriceInput("usd", "en-US");
    expect(input.step).toBe("0.01");
    expect(input.placeholder).toBe("$0.00");
  });

  it("takes whole units in a zero-decimal currency", () => {
    const input = builderPriceInput("jpy", "en-US");
    expect(input.step).toBe("1");
    expect(input.placeholder).not.toContain(".");
  });
});
