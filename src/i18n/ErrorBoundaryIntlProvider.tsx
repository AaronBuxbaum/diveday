"use client";

import { createContext, type ReactNode, useContext, useSyncExternalStore } from "react";
import type {
  ErrorBoundaryMessages,
  ErrorBoundaryMessagesByLocale,
} from "./error-boundary-messages";
import { DEFAULT_DIVER_LOCALE, isDiverLocale } from "./settings";

/**
 * Puts the `errorBoundary` namespace above an `error.tsx` **without making the
 * segment layout request-scoped** (ADR 20260804-instant-navigation).
 *
 * `DiverIntlProvider` needs its locale resolved before it renders, and the only
 * source is `requestLocale()` — a `headers()` read. In a segment layout that
 * read blocks the whole route out of a static shell, because a layout wraps
 * `children` and there is nothing to put a `<Suspense>` boundary around: the
 * page cannot render before the provider does. Nine routes paid that price for
 * four strings — the seven bearer-token routes and the public shop namespace.
 *
 * So the locale moves to the client. Both bundles' `errorBoundary` sections
 * arrive as a prop (see `error-boundary-messages.ts` — about 600 bytes, versus
 * ~500 for the one the server used to pick), and this picks between them from
 * `document.documentElement.lang`. That attribute is set before first paint by
 * the root layout's inline `localeCorrectionScript`, off `navigator.languages`
 * — the same list the browser builds `Accept-Language` from, and the same
 * two-pass match (`src/i18n/negotiate.ts`). So the boundary still follows the
 * reader's own device language, which is what ADR
 * 20260803-error-boundary-copy-bridge decided it should do; only *where* that
 * choice is made has moved.
 *
 * The boundary reads that attribute when it shows, so it also follows the language a staff member
 * picked: `DocumentLanguage` in the staff shell writes their choice there.
 *
 * The words go down a plain context rather than next-intl's own provider. They take no values, and
 * this sits above every staff page: the message formatter is 14 KB of script on Today and the manifest.
 */
const ErrorBoundaryCopy = createContext<ErrorBoundaryMessagesByLocale | null>(null);

const languageHoldsStill = () => () => {};

/**
 * `useTranslations("errorBoundary")` for an `error.tsx`, without the formatter. It names the namespace
 * so that every reader of a key can still be found by searching for it.
 */
export function useBoundaryTranslations(_namespace: "errorBoundary") {
  const byLocale = useContext(ErrorBoundaryCopy);
  const lang = useSyncExternalStore(
    languageHoldsStill,
    () => document.documentElement.lang,
    () => DEFAULT_DIVER_LOCALE,
  );
  if (!byLocale)
    throw new Error("useBoundaryTranslations needs an ErrorBoundaryIntlProvider above it");
  const copy = byLocale[isDiverLocale(lang) ? lang : DEFAULT_DIVER_LOCALE];
  return (key: keyof ErrorBoundaryMessages): string => copy[key];
}

export function ErrorBoundaryIntlProvider({
  messagesByLocale,
  children,
}: {
  messagesByLocale: ErrorBoundaryMessagesByLocale;
  children: ReactNode;
}) {
  return <ErrorBoundaryCopy value={messagesByLocale}>{children}</ErrorBoundaryCopy>;
}
