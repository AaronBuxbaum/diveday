import { shopPath } from "./staff-notices";

/**
 * Every row or group of Settings that a link elsewhere in the app lands on. A link is built from
 * this list, and the settings page's test opens each one, so none can point at a row that is gone.
 */
export const SETTINGS_FRAGMENTS = [
  "buddyCredit",
  "contact",
  "crewSchedule",
  "data",
  "money",
  "stripe",
  "units",
] as const;

type SettingsFragment = (typeof SETTINGS_FRAGMENTS)[number];

/** The place inside Settings, from the shop's own root. */
export function settingsFragmentPath(fragment: SettingsFragment): string {
  return `/settings#${fragment}`;
}

export function settingsFragmentHref(shopSlug: string, fragment: SettingsFragment): string {
  return `${shopPath(shopSlug)}${settingsFragmentPath(fragment)}`;
}
