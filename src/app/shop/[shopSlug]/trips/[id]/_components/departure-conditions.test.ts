import { describe, expect, it } from "vitest";
import { staffTranslator } from "@/i18n/staff-messages";
import { aShop } from "@/test/shop";
import { aTrip } from "@/test/trip";
import { departureConditionReads } from "./departure-conditions";

const t = staffTranslator("en-US");

describe("departureConditionReads", () => {
  it("starts nothing when the page shows no details", async () => {
    const reads = departureConditionReads({
      showDetails: false,
      trip: aTrip({ startsAt: new Date("2026-07-25T12:00:00Z") }),
      tripDiveList: [],
      scheduleDayCount: 1,
      shop: aShop({ timezone: "America/New_York" }),
      locale: "en-US",
      t,
    });
    expect(await reads.automatedForecast).toBeNull();
    expect(await reads.tideLines).toEqual([]);
  });

  it("reads no tide for a departure with no stationed site", async () => {
    const reads = departureConditionReads({
      showDetails: true,
      trip: aTrip({
        startsAt: new Date("2026-07-25T12:00:00Z"),
        plannedDives: 1,
        diveMode: "boat",
      }),
      tripDiveList: [],
      scheduleDayCount: 1,
      shop: aShop({ timezone: "America/New_York" }),
      locale: "en-US",
      t,
    });
    expect(await reads.automatedForecast).toBeNull();
    expect(await reads.tideLines).toEqual([]);
  });
});
