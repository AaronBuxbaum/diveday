import { describe, expect, it } from "vitest";
import { isShopCurrency, SHOP_CURRENCIES } from "@/lib/money/money";
import { CURATED_TIMEZONE_GROUPS, type CuratedTimeZone } from "@/lib/time/timezones";
import {
  NO_LOCAL_CURRENCY,
  shopDefaults,
  shopDefaultsForTimeZone,
  ZONE_COUNTRY,
  ZONE_CURRENCY,
} from "./curated-defaults";

/**
 * **Two curated lists describe the same imagined shop, and they must agree
 * about where it can be** (issue #682).
 *
 * `CURATED_TIMEZONE_GROUPS` exists so a shop in Bonaire, Roatán, Raja Ampat,
 * the Maldives or Fiji can finish signing up without hunting through every IANA
 * zone. `SHOP_CURRENCIES` is curated on the same principle — "every entry is
 * somewhere dive shops actually operate". Seven curated zones had no currency
 * on that list, and `toShopCurrency` silently reads an unrecognised value back
 * as `usd`, so nothing anywhere errored: the shop just priced in dollars.
 *
 * This is the guard that stops the two drifting apart again. Every curated zone
 * either has its country's currency on the picker, or carries a written reason.
 *
 * The two tables moved into `./curated-defaults.ts` when onboarding started
 * deriving a shop's currency from them (issue #712) — a derivation and its
 * guard must read the same rows, or the guard is describing a table nobody
 * uses.
 */

const curatedZones = CURATED_TIMEZONE_GROUPS.flatMap((group) => [...group.zones]);

describe("the curated timezone shortcuts and the currency picker", () => {
  it("offer a currency for every zone, or say why not", () => {
    const unexplained = curatedZones.filter(
      (zone) => !isShopCurrency(ZONE_CURRENCY[zone]) && !NO_LOCAL_CURRENCY[zone],
    );
    expect(unexplained).toEqual([]);
  });

  it("gives every exemption a written reason", () => {
    for (const [zone, reason] of Object.entries(NO_LOCAL_CURRENCY)) {
      expect(reason, zone).toMatch(/Stripe|USD|dollar/);
      expect(reason.length, zone).toBeGreaterThan(30);
    }
  });

  it("keeps no exemption for a currency the picker actually has", () => {
    // The half that makes this a ratchet rather than a rug: the day a currency
    // is added, its exemption has to go, or the list rots into a record of
    // decisions nobody re-made.
    const stale = Object.keys(NO_LOCAL_CURRENCY).filter((zone) =>
      isShopCurrency(ZONE_CURRENCY[zone as CuratedTimeZone]),
    );
    expect(stale).toEqual([]);
  });

  it("names a currency for every curated zone", () => {
    // `ZONE_CURRENCY` is typed `Record<CuratedTimeZone, …>`, so a new shortcut
    // zone is a compile error rather than a silent gap — this asserts the
    // runtime shape too, since the table is hand-written.
    expect(curatedZones.filter((zone) => !ZONE_CURRENCY[zone])).toEqual([]);
  });

  it("still offers the currencies the picker is built around", () => {
    // A sanity floor: this test would also pass on an empty currency list.
    for (const currency of ["usd", "eur", "gbp", "mxn", "thb", "idr", "aud", "nzd", "egp"]) {
      expect(SHOP_CURRENCIES).toContain(currency);
    }
  });
});

/**
 * **The derivation, which is why the tables above are production code now.**
 *
 * A shop that has just told DiveDay it is in `America/Cancun` should not be
 * created pricing in dollars (issue #712).
 */
describe("what a shop's timezone starts it on", () => {
  it("prices a Cozumel shop in pesos and a Florida shop in feet", () => {
    expect(shopDefaultsForTimeZone("America/Cancun")).toEqual({
      currency: "mxn",
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
    expect(shopDefaultsForTimeZone("America/New_York")).toEqual({
      currency: "usd",
      depthUnit: "feet",
      temperatureUnit: "fahrenheit",
    });
  });

  it("falls back to USD where Stripe cannot reach, rather than leaving a gap", () => {
    // Not a shortcoming of the table: a shop in Roatán or Malé cannot open a
    // connected account in any currency, so its own currency is not on the
    // picker and USD is the honest starting point. The exemption list above is
    // what records that.
    for (const zone of Object.keys(NO_LOCAL_CURRENCY)) {
      expect(shopDefaultsForTimeZone(zone).currency, zone).toBe("usd");
    }
  });

  it("leaves a zone outside the curated shortcuts on today's defaults", () => {
    // The picker still offers every IANA zone; only the shortcuts are curated.
    expect(shopDefaultsForTimeZone("Europe/Warsaw")).toEqual({
      currency: "usd",
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
  });

  it("only ever derives a currency the picker actually offers", () => {
    // The whole table, not a sample: deriving `hnl` would store a currency
    // `toShopCurrency` reads back as `usd`, which is the silent failure the
    // guard above exists to prevent, arriving through a different door.
    for (const zone of curatedZones) {
      expect(SHOP_CURRENCIES, zone).toContain(shopDefaultsForTimeZone(zone).currency);
    }
  });

  it("gives every curated zone a depth unit its divers would recognize", () => {
    // Feet only where it is the standard on the boat and the agency card.
    const feet = curatedZones.filter((zone) => shopDefaultsForTimeZone(zone).depthUnit === "feet");
    expect(feet.sort()).toEqual([
      "America/Chicago",
      "America/Denver",
      "America/Los_Angeles",
      "America/New_York",
      "America/Puerto_Rico",
      "Pacific/Honolulu",
    ]);
  });
});

/**
 * **Units follow the shop's country** (UX review 2026-10-10, item 5). A Key
 * Largo shop read "6–12 m" and "27°C" to Florida divers, and a fresh US shop
 * was guessed into feet but left on Celsius. One rule now: the country decides
 * depth, temperature and currency together, and a shop that has only told us
 * its timezone gets the country that zone is in.
 */
describe("what a shop's country starts it on", () => {
  it("starts a US shop on feet, Fahrenheit and dollars", () => {
    expect(shopDefaults({ country: "US", timeZone: "America/New_York" })).toEqual({
      currency: "usd",
      depthUnit: "feet",
      temperatureUnit: "fahrenheit",
    });
    // Lowercase and padded the way a typed address might arrive.
    expect(shopDefaults({ country: " us ", timeZone: "Europe/Warsaw" }).depthUnit).toBe("feet");
  });

  it("starts most other countries metric", () => {
    expect(shopDefaults({ country: "MX", timeZone: "America/Cancun" })).toEqual({
      currency: "mxn",
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
    expect(shopDefaults({ country: "AU", timeZone: "Australia/Sydney" })).toMatchObject({
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
  });

  it("lets the country win over a zone that says otherwise", () => {
    // A Cozumel shop whose owner set the clock to New York is still in Mexico.
    expect(shopDefaults({ country: "MX", timeZone: "America/New_York" })).toMatchObject({
      currency: "mxn",
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
  });

  it("falls back to the zone's country when none is on file", () => {
    expect(shopDefaults({ country: null, timeZone: "Pacific/Honolulu" })).toEqual(
      shopDefaultsForTimeZone("Pacific/Honolulu"),
    );
    expect(shopDefaults({ timeZone: "Pacific/Honolulu" }).temperatureUnit).toBe("fahrenheit");
  });

  it("names a country for every curated zone", () => {
    expect(curatedZones.filter((zone) => !/^[A-Z]{2}$/.test(ZONE_COUNTRY[zone] ?? ""))).toEqual([]);
  });

  it("never splits depth and temperature for a curated zone", () => {
    for (const zone of curatedZones) {
      const { depthUnit, temperatureUnit } = shopDefaultsForTimeZone(zone);
      expect(temperatureUnit === "fahrenheit", zone).toBe(depthUnit === "feet");
    }
  });
});

/**
 * **A euro shop starts in euros** (#2422). Spanish is a shipped locale, and a
 * shop in Spain, Italy or Malta was created pricing in dollars because the only
 * European shortcut zone is London. Every member of the euro area is named
 * here by country, and its zones are known to sign-up, which passes only the
 * timezone.
 */
describe("a shop in the euro area", () => {
  const EURO_AREA = [
    "AT",
    "BE",
    "BG",
    "CY",
    "DE",
    "EE",
    "ES",
    "FI",
    "FR",
    "GR",
    "HR",
    "IE",
    "IT",
    "LT",
    "LU",
    "LV",
    "MT",
    "NL",
    "PT",
    "SI",
    "SK",
  ];

  it.each(EURO_AREA)("starts a shop in %s on euros, metres and Celsius", (country) => {
    expect(shopDefaults({ country, timeZone: "America/New_York" })).toEqual({
      currency: "eur",
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
  });

  it.each([
    ["Europe/Madrid", "eur"],
    ["Atlantic/Canary", "eur"],
    ["Europe/Rome", "eur"],
    ["Europe/Malta", "eur"],
    ["Europe/Athens", "eur"],
    ["Europe/Lisbon", "eur"],
    ["Atlantic/Madeira", "eur"],
    ["Europe/Paris", "eur"],
    ["America/Martinique", "eur"],
    ["America/Guadeloupe", "eur"],
    ["Indian/Reunion", "eur"],
  ])("starts a shop that signed up in %s on %s", (zone, currency) => {
    expect(shopDefaultsForTimeZone(zone).currency).toBe(currency);
  });

  it("leaves a European shop outside the euro area alone", () => {
    expect(shopDefaults({ country: "GB", timeZone: "Europe/London" }).currency).toBe("gbp");
    expect(shopDefaults({ country: "PL", timeZone: "Europe/Warsaw" }).currency).toBe("usd");
    // Zurich is no longer a guess at dollars (#2571); Warsaw is known to be in
    // Poland, whose złoty DiveDay does not offer, so it still starts in dollars.
    expect(shopDefaultsForTimeZone("Europe/Zurich").currency).toBe("chf");
    expect(shopDefaultsForTimeZone("Europe/Warsaw").currency).toBe("usd");
  });

  it("keeps the dive countries on their own currencies by country alone", () => {
    expect(shopDefaults({ country: "EG", timeZone: "Europe/Madrid" }).currency).toBe("egp");
    expect(shopDefaults({ country: "TH", timeZone: "Europe/Madrid" }).currency).toBe("thb");
    expect(shopDefaults({ country: "ID", timeZone: "Europe/Madrid" }).currency).toBe("idr");
    expect(shopDefaults({ country: "PH", timeZone: "Europe/Madrid" }).currency).toBe("php");
    expect(shopDefaults({ country: "MX", timeZone: "Europe/Madrid" }).currency).toBe("mxn");
    // Stripe does not operate in Belize or Honduras: dollars, by country too.
    expect(shopDefaults({ country: "BZ", timeZone: "Europe/Madrid" }).currency).toBe("usd");
    expect(shopDefaults({ country: "HN", timeZone: "Europe/Madrid" }).currency).toBe("usd");
  });
});

/**
 * **A new shop's units follow the country its timezone is in, for every zone
 * that has one** (issue #2571, decided 2026-10-16: option B, no new sign-up
 * field). Sign-up passes only the timezone, and the lookup used to know the
 * curated shortcuts and the euro area alone, so a shop in Zurich, Warsaw or
 * Tokyo started in US dollars, and a Phoenix shop in metres.
 */
describe("a shop that gave only a timezone outside the curated zones", () => {
  it.each([
    ["Europe/Zurich", "chf"],
    ["Asia/Tokyo", "jpy"],
    ["America/Toronto", "cad"],
    ["America/Vancouver", "cad"],
    ["Australia/Perth", "aud"],
    ["Australia/Brisbane", "aud"],
    ["America/Sao_Paulo", "brl"],
    ["Asia/Kuala_Lumpur", "myr"],
    ["Africa/Johannesburg", "zar"],
    ["Asia/Jerusalem", "ils"],
    ["Europe/Copenhagen", "dkk"],
    ["Europe/Oslo", "nok"],
    ["Europe/Stockholm", "sek"],
    ["America/Mexico_City", "mxn"],
    ["Europe/Monaco", "eur"],
    ["America/Cayenne", "eur"],
  ])("starts a shop in %s on %s", (zone, currency) => {
    expect(shopDefaultsForTimeZone(zone).currency).toBe(currency);
  });

  it("starts a shop in Tokyo on yen, metres and Celsius", () => {
    expect(shopDefaultsForTimeZone("Asia/Tokyo")).toEqual({
      currency: "jpy",
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
  });

  it("starts a shop in Warsaw in metres and Celsius, and in dollars because DiveDay offers no złoty", () => {
    expect(shopDefaultsForTimeZone("Europe/Warsaw")).toEqual({
      currency: "usd",
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
  });

  it.each([
    "America/Phoenix",
    "America/Anchorage",
    "America/Detroit",
    "America/Boise",
    "America/Indiana/Indianapolis",
    "America/Adak",
    "Pacific/Guam",
  ])("starts a shop in %s on dollars, feet and Fahrenheit", (zone) => {
    expect(shopDefaultsForTimeZone(zone)).toEqual({
      currency: "usd",
      depthUnit: "feet",
      temperatureUnit: "fahrenheit",
    });
  });

  it("leaves a zone no table knows on the defaults, metres and Celsius", () => {
    expect(shopDefaultsForTimeZone("Nowhere/Atlantis")).toEqual({
      currency: "usd",
      depthUnit: "meters",
      temperatureUnit: "celsius",
    });
  });

  it("never lets the wider table overrule a curated zone", () => {
    for (const zone of Object.keys(ZONE_COUNTRY) as CuratedTimeZone[]) {
      expect(shopDefaults({ timeZone: zone })).toEqual(
        shopDefaults({ country: ZONE_COUNTRY[zone], timeZone: zone }),
      );
    }
  });

  it("only ever names a currency DiveDay offers", () => {
    for (const zone of Intl.supportedValuesOf("timeZone")) {
      expect(isShopCurrency(shopDefaultsForTimeZone(zone).currency)).toBe(true);
    }
  });
});
