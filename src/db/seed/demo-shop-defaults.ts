import { shopDefaults } from "@/lib/shop-setup/curated-defaults";
import { DEMO_SHOP_TIMEZONE } from "./clock";

export const DEMO_BOAT_CAPACITIES = {
  "Mantis I": 17,
  "Mantis II": 20,
} as const;

/**
 * **The demo's units follow its country**, by the one rule every shop starts
 * on (`shopDefaults`): Blue Mantis is in Key Largo, so depths read in feet,
 * the water in Fahrenheit and prices in dollars. It used to seed metres and
 * Celsius, so a Florida diver read "6–12 m" and "27°C". Shared by the canonical shop, a minted one,
 * and the reset that
 * puts back what a spec flipped.
 */
export const DEMO_SHOP_UNITS = shopDefaults({ country: "US", timeZone: DEMO_SHOP_TIMEZONE });
/** The two unit columns alone, for the reset that puts them back. */
export const DEMO_SHOP_UNIT_COLUMNS = {
  depthUnit: DEMO_SHOP_UNITS.depthUnit,
  temperatureUnit: DEMO_SHOP_UNITS.temperatureUnit,
};
