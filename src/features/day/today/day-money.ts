import type { DbExecutor } from "@/db/client";
import { queryAll } from "@/db/platform/query-helpers";
import {
  CREW_THANKS_DAYS,
  type CrewThanksLine,
  readCrewThanks,
} from "@/features/after-the-dive/crew-thanks";
import {
  type CrewMonth,
  crewMonth,
  crewTipShare,
  tipsByDeparture,
} from "@/features/after-the-dive/crew-tips";
import { getMonthlyReport, summarizeMonth } from "@/features/reports/reporting";
import { nowDate } from "@/lib/time/clock";
import { shiftInstantByCalendarDays, shopMonthBounds, utcToWallTime } from "@/lib/time/zoned";
import { type DayTakings, dayTakings } from "./closeout";

/** The reader's own crew lines on Today: their share of paid tips this week, and their month on the boats (null before they have crewed one). */
export type CrewReading = {
  tipsCents: number;
  month: (CrewMonth & { month: number }) | null;
  thanks: CrewThanksLine[];
};

/**
 * The Today page's money reads, in one round trip of the second wave (ADR 20260919-one-idea, decision I).
 * The day's takings reuse `getMonthlyReport` over `shopDayBounds`, so tonight's figure and `/reports` cannot disagree; `store.trips.test.ts` pins them.
 * Gated before it is read (`withTakings`), so a reader without the money gate never causes the query. The reader's own tips and month need no gate.
 */
export async function readDayMoney(
  db: DbExecutor,
  shop: { id: string; currency: string; timezone: string },
  day: { from: Date; to: Date },
  reader: { personId: string; withTakings: boolean },
): Promise<{ takings: DayTakings | null; crew: CrewReading }> {
  const week = { from: shiftInstantByCalendarDays(day.from, -6, shop.timezone), to: day.to };
  const wall = utcToWallTime(day.from, shop.timezone);
  const month = shopMonthBounds({ year: wall.year, month: wall.month }, shop.timezone);
  const [report, boatTips, tipsCents, season, thanks] = await queryAll(db, [
    async () =>
      reader.withTakings
        ? getMonthlyReport(db, shop.id, day.from, day.to, {
            currency: shop.currency,
            timeZone: shop.timezone,
          })
        : null,
    async () => (reader.withTakings ? tipsByDeparture(db, shop.id, day) : []),
    () => crewTipShare(db, shop.id, reader.personId, week),
    () => crewMonth(db, shop.id, reader.personId, { from: month.from, now: nowDate() }),
    () =>
      readCrewThanks(
        db,
        shop.id,
        reader.personId,
        shiftInstantByCalendarDays(day.to, -CREW_THANKS_DAYS, shop.timezone),
      ),
  ]);
  return {
    takings: report ? dayTakings(summarizeMonth(report), boatTips) : null,
    crew: {
      tipsCents,
      month: season.boats > 0 ? { ...season, month: wall.month } : null,
      thanks,
    },
  };
}
