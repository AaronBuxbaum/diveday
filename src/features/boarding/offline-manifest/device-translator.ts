"use client";

import { deviceLocale } from "@/features/boarding/manifest-deck";
import { matchLocale } from "@/i18n/negotiate";
import { offlineManifestTranslator } from "@/i18n/offline-manifest-messages";
import { DEFAULT_DIVER_LOCALE, type DiverLocale } from "@/i18n/settings";

/**
 * Called in this client module, not passed across the RSC boundary: this view has no server parent
 * request. Three namespaces, not the whole staff bundle (`@/i18n/offline-manifest-messages`).
 */
export function translatorForThisDevice() {
  const requested = deviceLocale();
  const resolved: DiverLocale = requested
    ? // mutation-ok: matchLocale reads only the tag, and returns a locale or null, so the weight and `||` change nothing
      (matchLocale([{ tag: requested, quality: 1 }]) ?? DEFAULT_DIVER_LOCALE)
    : DEFAULT_DIVER_LOCALE;
  return { t: offlineManifestTranslator(resolved), locale: resolved };
}
