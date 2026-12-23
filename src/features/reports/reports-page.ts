import type { AppDb } from "@/db/client";
import { getMonthDeparturesWithEmptySeats } from "@/features/bookings/open-seats";
import { assembleCrewSheet, crewSheetForMonth } from "@/features/crew-and-boats/crew-sheet";
import { getMonthMoneyDetail } from "@/features/reports/report-lines";
import {
  crewCountsByTrip,
  earliestImportedFinancialHistoryDate,
  earliestReportedTripStart,
  getMonthlyReport,
  pagedMonthlyReportTrips,
} from "@/features/reports/reporting";
import type { MonthRef } from "@/lib/time/calendar";

type ShopMoney = { currency: string; timeZone: string };

/**
 * The oldest instants this shop could have anything to report on: its first
 * reported departure, and its first imported payment or refund day. The
 * month report's floor is read from these before the month is chosen.
 */
export async function getReportsFloor(db: AppDb, shopId: string, currency: string) {
  const [earliestTripStart, earliestImportedFinancialDate] = await Promise.all([
    earliestReportedTripStart(db, shopId),
    earliestImportedFinancialHistoryDate(db, shopId, currency),
  ]);
  return { earliestTripStart, earliestImportedFinancialDate };
}

/**
 * The month report's question in one call, once the month is chosen: its
 * totals, one page of its departures with their crew counts, the baseline
 * window's totals, the money detail, the departures that left with empty
 * seats, who worked them, and, while the month is under way, its sailed half.
 */
export async function getReportsMonth(
  db: AppDb,
  shopId: string,
  input: {
    month: MonthRef;
    start: Date;
    end: Date;
    now: Date;
    page: number;
    shopMoney: ShopMoney;
    baselineWindow: { start: Date; end: Date } | null;
    underWay: boolean;
    locale: string;
  },
) {
  const { month, start, end, now, page, shopMoney, baselineWindow, underWay, locale } = input;
  const [report, tripPage, baseline, moneyDetail, emptySeats, sailed, crewSheet] =
    await Promise.all([
      getMonthlyReport(db, shopId, start, end, shopMoney),
      pagedMonthlyReportTrips(db, shopId, start, end, { page }),
      baselineWindow
        ? getMonthlyReport(db, shopId, baselineWindow.start, baselineWindow.end, shopMoney)
        : Promise.resolve(null),
      getMonthMoneyDetail(db, {
        shopId,
        startUtc: start,
        endUtc: end,
        now,
        shopMoney,
        payoutMonth: month,
      }),
      // The departures that left with empty seats, on the debrief's own rule.
      getMonthDeparturesWithEmptySeats(db, shopId, { startUtc: start, endUtc: end }, now),
      underWay ? getMonthlyReport(db, shopId, start, now, shopMoney) : null,
      crewSheetForMonth(db, shopId, shopMoney.timeZone, month, now),
    ]);
  // How many crew were assigned per departure on this page: the number only,
  // never a cost, scoped to the ledger's own page of trips.
  const crewCounts = tripPage.trips.length
    ? await crewCountsByTrip(
        db,
        shopId,
        tripPage.trips.map((trip) => trip.tripId),
      )
    : new Map<string, number>();
  const crewMonth = assembleCrewSheet({ ...crewSheet, locale }).filter((row) => row.personId);
  return { report, tripPage, baseline, moneyDetail, emptySeats, sailed, crewCounts, crewMonth };
}
