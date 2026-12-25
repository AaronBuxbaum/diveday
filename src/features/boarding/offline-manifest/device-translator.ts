"use client";

import { deviceLocale } from "@/features/boarding/manifest-deck";
import { negotiateLocale } from "@/i18n/negotiate";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { DEFAULT_DIVER_LOCALE } from "@/i18n/settings";

/**
 * Called in this client module, not passed across the RSC boundary: this view has no server parent
 * request. Three namespaces, not the whole staff bundle (`@/i18n/offline-manifest-messages`).
 */
export function translatorForThisDevice() {
  const resolved = negotiateLocale(deviceLocale(), DEFAULT_DIVER_LOCALE);
  return { t: offlineManifestTranslator(resolved), locale: resolved };
}
