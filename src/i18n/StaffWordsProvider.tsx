"use client";

import { type ReactNode, useMemo } from "react";
import { type StaffWords, StaffWordsContext } from "./staff-words-context";

/** The client half of `StaffIntlProvider`; nothing else mounts it. */
export function StaffWordsProvider({
  locale,
  timeZone,
  words,
  children,
}: {
  locale: string;
  timeZone: string;
  words: StaffWords;
  children: ReactNode;
}) {
  const value = useMemo(() => ({ locale, timeZone, words }), [locale, timeZone, words]);
  return <StaffWordsContext value={value}>{children}</StaffWordsContext>;
}
