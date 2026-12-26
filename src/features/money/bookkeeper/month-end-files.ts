import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import { crewSheetFile } from "@/features/crew-and-boats/crew-sheet";
import { ordersMonthFile } from "@/features/money/orders-file";
import { type MonthFileShop, monthReportFile } from "@/features/reports/month-report";
import { staffTranslator } from "@/i18n/staff-messages";
import type { MonthRef } from "@/lib/time/calendar";

/**
 * **A month's three files for the bookkeeper**: the report, the orders and the crew sheet, built by
 * the same functions their own download doors use.
 */
export async function monthEndFiles(
  db: DbExecutor,
  shop: MonthFileShop,
  month: MonthRef,
  now: Date,
  locale: string,
): Promise<{ fileName: string; csv: string }[]> {
  // `queryAll`, never `Promise.all` over one executor: it runs them one by
  // one should a transaction ever be passed in (security review N5).
  return queryAll(db, [
    () => monthReportFile(db, shop, month, now, staffTranslator(locale)),
    () => ordersMonthFile(db, shop, month),
    () => crewSheetFile(db, shop, month, now, locale),
  ]);
}
