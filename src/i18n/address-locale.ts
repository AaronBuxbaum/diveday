import { DEFAULT_DIVER_LOCALE, type DiverLocale } from "./settings";

/** `?lang=es` on DiveDay's own public pages only (ADR 20260812-reader-chosen-language, point 6). */
export const LOCALE_PARAM = "lang";
export const ADDRESS_LOCALE_HEADER = "x-diveday-address-locale";

export const SPANISH: DiverLocale = "es-ES";

const LANGUAGES: Record<string, DiverLocale> = { es: SPANISH };

const OWN_PAGES =
  /^\/(?:(?:product|switching|water)(?:\/[^/]+)?|pricing|about|find-your-booking|terms|privacy)?\/?$/;

// Built once per language before anybody visits; no link names a copy (ADR 20270102-marketing-pages-built-per-language).
const BUILT_PER_LANGUAGE =
  /^\/(?:(?:product|switching)(?:\/[^/]+)?|pricing|about|terms|privacy)?\/?$/;

export const SPANISH_COPIES = "/es";

export function languageCopyPath(pathname: string, locale: DiverLocale): string | null {
  if (locale === DEFAULT_DIVER_LOCALE || !BUILT_PER_LANGUAGE.test(pathname)) return null;
  return pathname === "/" ? SPANISH_COPIES : `${SPANISH_COPIES}${pathname}`;
}

export function addressLocale(pathname: string, params: URLSearchParams): DiverLocale | null {
  const asked = params.get(LOCALE_PARAM);
  return asked !== null && Object.hasOwn(LANGUAGES, asked) && OWN_PAGES.test(pathname)
    ? (LANGUAGES[asked] ?? null)
    : null;
}

export function localizedPath(path: string, locale: DiverLocale | null): string {
  const language = Object.keys(LANGUAGES).find((key) => LANGUAGES[key] === locale);
  return language ? `${path}?${LOCALE_PARAM}=${language}` : path;
}

export function languageAlternates(path: string): Record<string, string> {
  return {
    en: path,
    ...Object.fromEntries(
      Object.entries(LANGUAGES).map(([language, locale]) => [
        language,
        localizedPath(path, locale),
      ]),
    ),
    "x-default": path,
  };
}
