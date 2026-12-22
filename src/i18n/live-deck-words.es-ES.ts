import manifest from "./locales/es-ES/staff/manifest.json";
import shared from "./locales/es-ES/staff/shared.json";
import words from "./locales/es-ES/words.json";
import { manifestTranslatorOver } from "./manifest-translator";

export const liveDeckTranslator = manifestTranslatorOver("es-ES", { manifest, shared, words });
