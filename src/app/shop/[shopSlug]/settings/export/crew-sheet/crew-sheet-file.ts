import type { DbExecutor } from "@/db/client";
import {
  assembleCrewSheet,
  buildCrewSheetCsv,
  crewSheetFileName,
  crewSheetForMonth,
} from "@/features/crew-and-boats/crew-sheet";
import { staffTranslator } from "@/i18n/staff-messages";
import { toShopCurrency } from "@/lib/money/money";
import { type MonthRef, monthKey } from "@/lib/time/calendar";
import { cachedListFormat } from "@/lib/time/intl-cache";

/**
 * **One month's crew sheet as a file**: what the Settings door downloads, and the third of the
 * month-end files the bookkeeper's email attaches, built once so the two cannot drift.
 */
export async function crewSheetFile(
  db: DbExecutor,
  shop: { id: string; slug: string; timezone: string; currency: string },
  month: MonthRef,
  now: Date,
  locale: string,
): Promise<{ fileName: string; csv: string }> {
  const t = staffTranslator(locale);
  const input = await crewSheetForMonth(db, shop.id, shop.timezone, month, now);
  const csv = buildCrewSheetCsv({
    rows: assembleCrewSheet({ ...input, locale }),
    currency: toShopCurrency(shop.currency),
    /**
     * **The header row is localized**, unlike the full-shop bundle's (which carries database column
     * names, machine to machine) and the monthly report's (fixed English).
     */
    header: [
      t("settings.crewSheet.column.person"),
      t("settings.crewSheet.column.roles"),
      t("settings.crewSheet.column.departures"),
      t("settings.crewSheet.column.days"),
      t("settings.crewSheet.column.hours"),
      t("settings.crewSheet.column.taught"),
      t("settings.crewSheet.column.certified"),
      t("settings.crewSheet.column.tips"),
      t("settings.crewSheet.column.currency"),
    ],
    roleLabels: {
      instructor: t("trips.crew.roleInstructor"),
      divemaster: t("trips.crew.roleDivemaster"),
      captain: t("trips.crew.roleCaptain"),
      crew: t("trips.crew.roleCrew"),
    },
    roleUnspecifiedLabel: t("trips.crew.roleUnspecified"),
    unassignedLabel: t("settings.crewSheet.unassigned"),
    joinRoles: (roles) => cachedListFormat(locale, { type: "unit" }).format(roles),
  });
  return { fileName: crewSheetFileName(shop.slug, monthKey(month)), csv };
}
