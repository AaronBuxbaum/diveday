import { cookieValue } from "@/lib/platform/document-cookie";
import { LOCALE_COOKIE } from "./locale-cookie";
import { DEFAULT_DIVER_LOCALE, type DiverLocale, isDiverLocale } from "./settings";

/** The reader's pick, else the language `localeCorrectionScript` put on the document. */
export function readerLocaleInBrowser(): DiverLocale {
  const picked = cookieValue(document.cookie, LOCALE_COOKIE);
  if (isDiverLocale(picked)) return picked;
  const shown = document.documentElement.lang;
  return isDiverLocale(shown) ? shown : DEFAULT_DIVER_LOCALE;
}
