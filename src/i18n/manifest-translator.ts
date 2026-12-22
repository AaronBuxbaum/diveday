import { createTranslator } from "next-intl";
import type enManifest from "./locales/en-US/staff/manifest.json";
import type enShared from "./locales/en-US/staff/shared.json";
import type enWords from "./locales/en-US/words.json";
import { messageFallback } from "./message-fallback";
import { translatorOnError } from "./on-error";
import type { DiverLocale } from "./settings";

type ManifestMessages = {
  manifest: typeof enManifest;
  shared: typeof enShared;
  words: typeof enWords;
};

export function manifestTranslatorOver(
  locale: DiverLocale,
  messages: object,
  fallback: object = messages,
) {
  return createTranslator({
    locale,
    messages: messages as ManifestMessages,
    onError: translatorOnError,
    getMessageFallback: ({ key }) => messageFallback(fallback, key),
  });
}
