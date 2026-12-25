import { describe, expect, it } from "vitest";
import type { Shop } from "@/db/schema";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { staffTranslator } from "@/i18n/staff-messages";
import { mustExist } from "@/lib/platform/must-exist";
import { aShop } from "@/test/shop";
import { firstRunSteps } from "./first-run-steps";

const shop = (units: Partial<Shop>) =>
  aShop({
    currency: "usd",
    depthUnit: "feet",
    temperatureUnit: "fahrenheit",
    timezone: "America/New_York",
    addressCountry: null,
    addressRegion: null,
    ...units,
  });

/**
 * **The units sentence names every unit the shop was started on**:
 * currency, depth and water temperature, all three picked for where the shop
 * is, by country when it gave one and by timezone otherwise.
 */
describe("the first-run units step", () => {
  const unitsBody = (t: StaffTranslator, on: Shop) =>
    mustExist(
      firstRunSteps(t, on, "blue-mantis", {
        contactDone: false,
        profileDone: false,
        unitsDone: false,
        diveSiteCount: 0,
        releaseDone: false,
        emergencyDone: false,
      }).beforeSchedule.find((step) => step.id === "units"),
      "the units step",
    ).body;

  it("names the currency, the depth unit and the temperature unit", () => {
    expect(unitsBody(staffTranslator("en-US"), shop({}))).toBe(
      "We picked USD, feet and Fahrenheit for where you are. Prices and depths are hard to change later.",
    );
  });

  it("follows a metric shop's units, in Spanish too", () => {
    const metric = shop({ currency: "eur", depthUnit: "meters", temperatureUnit: "celsius" });
    expect(unitsBody(staffTranslator("en-US"), metric)).toContain("EUR, meters and Celsius");
    expect(unitsBody(staffTranslator("es-ES"), metric)).toContain("EUR, metros y grados Celsius");
  });
});
