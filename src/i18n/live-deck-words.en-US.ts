import manifest from "./locales/en-US/staff/manifest.json";
import shared from "./locales/en-US/staff/shared.json";
import words from "./locales/en-US/words.json";
import { manifestTranslatorOver } from "./manifest-translator";

export const liveDeckTranslator = manifestTranslatorOver("en-US", { manifest, shared, words });
