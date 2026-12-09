import type { DiverMessageKey, DiverTranslator } from "@/i18n/messages";
import type { CuratedTimeZone, CuratedTimezoneGroupKey } from "@/lib/time/timezones";

/**
 * The words for the timezone picker's structure. `src/lib/time/timezones.ts` hands
 * back zone ids and group keys — data with no language in it — and this is
 * where those become headings and labels, the same division every other
 * domain-layer code in this file goes through.
 */
export const TIMEZONE_GROUP_KEYS: Record<CuratedTimezoneGroupKey | "allZones", DiverMessageKey> = {
  americas: "account.onboard.timezoneGroup.americas",
  caribbean: "account.onboard.timezoneGroup.caribbean",
  europeRedSea: "account.onboard.timezoneGroup.europeRedSea",
  asiaPacific: "account.onboard.timezoneGroup.asiaPacific",
  allZones: "account.onboard.timezoneGroup.allZones",
};

/**
 * A curated zone's label — how a shop owner names the place rather than how
 * IANA does ("Cancún / Cozumel", not "America/Cancun"). Only the pinned
 * shortcuts get one; every other zone in the full list reads as its own id,
 * which needs no translation and can't drift from what gets stored.
 */
export const CURATED_TIMEZONE_KEYS: Record<CuratedTimeZone, DiverMessageKey> = {
  "America/New_York": "account.onboard.timezone.eastern",
  "America/Chicago": "account.onboard.timezone.central",
  "America/Denver": "account.onboard.timezone.mountain",
  "America/Los_Angeles": "account.onboard.timezone.pacific",
  "Pacific/Honolulu": "account.onboard.timezone.hawaii",
  "America/Cancun": "account.onboard.timezone.cancun",
  "America/Belize": "account.onboard.timezone.belize",
  "America/Tegucigalpa": "account.onboard.timezone.roatan",
  "America/Cayman": "account.onboard.timezone.cayman",
  "America/Nassau": "account.onboard.timezone.nassau",
  "America/Puerto_Rico": "account.onboard.timezone.puertoRico",
  "America/Curacao": "account.onboard.timezone.bonaire",
  "Europe/London": "account.onboard.timezone.london",
  "Africa/Cairo": "account.onboard.timezone.cairo",
  "Indian/Maldives": "account.onboard.timezone.maldives",
  "Asia/Bangkok": "account.onboard.timezone.bangkok",
  "Asia/Jakarta": "account.onboard.timezone.jakarta",
  "Asia/Singapore": "account.onboard.timezone.singapore",
  "Asia/Makassar": "account.onboard.timezone.bali",
  "Asia/Manila": "account.onboard.timezone.manila",
  "Pacific/Palau": "account.onboard.timezone.palau",
  "Pacific/Fiji": "account.onboard.timezone.fiji",
  "Australia/Sydney": "account.onboard.timezone.sydney",
  "Pacific/Auckland": "account.onboard.timezone.auckland",
};

/** Both maps resolved in one reader's language, as `TimezoneOptions` takes them. */
export function timezonePickerLabels(t: DiverTranslator) {
  return {
    groupLabels: Object.fromEntries(
      Object.entries(TIMEZONE_GROUP_KEYS).map(([group, key]) => [group, t(key)]),
    ) as Record<CuratedTimezoneGroupKey | "allZones", string>,
    zoneLabels: Object.fromEntries(
      Object.entries(CURATED_TIMEZONE_KEYS).map(([zone, key]) => [zone, t(key)]),
    ) as Record<CuratedTimeZone, string>,
  };
}
