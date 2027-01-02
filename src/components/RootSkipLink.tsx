"use client";

import { useReducer, useSyncExternalStore } from "react";
import { SkipLink } from "@/components/SkipLink";
import { readerLocaleInBrowser } from "@/i18n/browser-locale";
import { DEFAULT_DIVER_LOCALE, type DiverLocale } from "@/i18n/settings";

const noSubscription = () => () => {};

/** The root skip link, in the reader's language without a request read that every page would wait on. */
export function RootSkipLink({ labels }: { labels: Record<DiverLocale, string> }) {
  const [, readLanguageAgain] = useReducer((count: number) => count + 1, 0);
  const locale = useSyncExternalStore(
    noSubscription,
    readerLocaleInBrowser,
    () => DEFAULT_DIVER_LOCALE,
  );
  return (
    <SkipLink
      href="#main-content"
      label={labels[locale]}
      level="root"
      onFocus={readLanguageAgain}
    />
  );
}
