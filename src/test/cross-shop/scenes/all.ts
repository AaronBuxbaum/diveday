import type { Scene } from "../scene";
import { ACCOUNTS_SCENES } from "./accounts";
import { AFTER_THE_DIVE_SCENES } from "./after-the-dive";
import { BOARDING_SCENES } from "./boarding";
import { BOOKINGS_SCENES } from "./bookings";
import { CERTIFICATIONS_SCENES } from "./certifications";
import { CREW_AND_BOATS_SCENES } from "./crew-and-boats";
import { DAY_SCENES } from "./day";
import { DEMO_SCENES } from "./demo";
import { GEAR_SCENES } from "./gear";
import { MESSAGES_SCENES } from "./messages";
import { MONEY_SCENES } from "./money";
import { PEOPLE_SCENES } from "./people";
import { PLATFORM_SCENES } from "./platform";
import { SAFETY_SCENES } from "./safety";
import { SHOP_SETUP_SCENES } from "./shop-setup";
import { SITES_SCENES } from "./sites";
import { TRAINING_SCENES } from "./training";
import { TRIPS_SCENES } from "./trips";
import { WAIVERS_SCENES } from "./waivers";

export const SCENES: ReadonlyMap<string, readonly Scene[]> = new Map([
  ["accounts", ACCOUNTS_SCENES],
  ["after-the-dive", AFTER_THE_DIVE_SCENES],
  ["boarding", BOARDING_SCENES],
  ["bookings", BOOKINGS_SCENES],
  ["certifications", CERTIFICATIONS_SCENES],
  ["crew-and-boats", CREW_AND_BOATS_SCENES],
  ["day", DAY_SCENES],
  ["demo", DEMO_SCENES],
  ["gear", GEAR_SCENES],
  ["messages", MESSAGES_SCENES],
  ["money", MONEY_SCENES],
  ["people", PEOPLE_SCENES],
  ["platform", PLATFORM_SCENES],
  ["safety", SAFETY_SCENES],
  ["shop-setup", SHOP_SETUP_SCENES],
  ["sites", SITES_SCENES],
  ["training", TRAINING_SCENES],
  ["trips", TRIPS_SCENES],
  ["waivers", WAIVERS_SCENES],
]);
