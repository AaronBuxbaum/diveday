"use client";

import { use, useMemo } from "react";
import type { StaffTranslator } from "./staff-messages";
import { staffWordsTranslator } from "./staff-words";
import { StaffWordsContext } from "./staff-words-context";

function useStaffWords() {
  const value = use(StaffWordsContext);
  if (!value) throw new Error("useStaffTranslations needs a StaffIntlProvider above it");
  return useMemo(() => staffWordsTranslator(value.locale, value.timeZone, value.words), [value]);
}

/**
 * `staffTranslator` for a staff Client Component: the same type and the same full keys, so
 * `t("schedule.builder.cancel")` reads alike on either side of the boundary and a helper that takes
 * a `StaffTranslator` serves both. A key the bundle lacks is a type error here, and a key the
 * provider above does not carry fails `pnpm check:repo intl-providers`.
 */
export function useStaffTranslations(): StaffTranslator {
  return useStaffWords();
}

/** Whether the provider above carries a message, for a key built from a code the server sent. */
export function useStaffHas(): (key: string) => boolean {
  return useStaffWords().has;
}
