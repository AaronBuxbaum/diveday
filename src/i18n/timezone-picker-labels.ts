import type { DiverMessageKey, DiverTranslator } from "@/i18n/messages";
import { keysOf, recordFrom } from "@/lib/platform/typed-record";
import type { CuratedTimeZone, CuratedTimezoneGroupKey } from "@/lib/time/timezones";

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
    groupLabels: {
      americas: t("account.onboard.timezoneGroup.americas"),
      caribbean: t("account.onboard.timezoneGroup.caribbean"),
      europeRedSea: t("account.onboard.timezoneGroup.europeRedSea"),
      asiaPacific: t("account.onboard.timezoneGroup.asiaPacific"),
      allZones: t("account.onboard.timezoneGroup.allZones"),
    } satisfies Record<CuratedTimezoneGroupKey | "allZones", string>,
    zoneLabels: recordFrom(keysOf(CURATED_TIMEZONE_KEYS), (zone) => t(CURATED_TIMEZONE_KEYS[zone])),
  };
}
