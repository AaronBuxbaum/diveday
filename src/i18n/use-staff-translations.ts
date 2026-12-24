"use client";

import { useTranslations } from "next-intl";
import type { StaffTranslator } from "./staff-messages";

/**
 * `staffTranslator` for a staff Client Component: the same type and the same full keys, so
 * `t("schedule.builder.cancel")` reads alike on either side of the boundary and a helper that takes
 * a `StaffTranslator` serves both. `useTranslations` itself types against the diver
 * `AppConfig.Messages`, so the staff type is declared here. A key the bundle lacks is a type
 * error here, and a key the provider above does not carry fails `pnpm check:repo intl-providers`.
 */
export const useStaffTranslations: () => StaffTranslator = useTranslations;
