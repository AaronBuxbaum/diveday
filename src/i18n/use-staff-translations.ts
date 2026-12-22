"use client";

import { useTranslations } from "next-intl";
import type { StaffTranslator } from "./staff-messages";

/**
 * `staffTranslator` for a staff Client Component: the same type and the same full keys, so
 * `t("schedule.builder.cancel")` reads alike on either side of the boundary and a helper that takes
 * a `StaffTranslator` serves both. `useTranslations` itself types against the diver
 * `AppConfig.Messages`, so this is the one place that cast lives. A key the bundle lacks is a type
 * error here, and a key the provider above does not carry fails `pnpm check:intl-providers`.
 */
export function useStaffTranslations(): StaffTranslator {
  // biome-ignore lint/plugin/unknownCast: next-intl types useTranslations against the diver bundle, so the staff bundle's keys reach it only through this cast
  return useTranslations() as unknown as StaffTranslator;
}
