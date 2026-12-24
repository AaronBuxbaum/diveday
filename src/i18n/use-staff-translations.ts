"use client";

import { use, useMemo } from "react";
import type { StaffTranslator } from "./staff-messages";
import { staffWordsTranslator } from "./staff-words";
import { StaffWordsContext } from "./staff-words-context";

/**
 * `staffTranslator` for a staff Client Component: the same type and the same full keys, so
 * `t("schedule.builder.cancel")` reads alike on either side of the boundary and a helper that takes
 * a `StaffTranslator` serves both. A key the bundle lacks is a type error here, and a key the
 * provider above does not carry fails `pnpm check:repo intl-providers`.
 */
export function useStaffTranslations(): StaffTranslator {
  const value = use(StaffWordsContext);
  if (!value) throw new Error("useStaffTranslations needs a StaffIntlProvider above it");
  return useMemo(() => staffWordsTranslator(value.locale, value.timeZone, value.words), [value]);
}
