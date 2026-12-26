import { settleOpenBoardingObservations } from "@/db/boarding/boarding-observations";
import { sendMissingDiverAlerts } from "@/db/boarding/missing-diver-alerts";
import { expireGroupHolds } from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import { sendDueCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { drainNotificationRetries } from "@/db/messages/notifications";
import { sendDuePackageGifts } from "@/db/money/package-gifts";
import { bringDemoBoatsAtSeaHome } from "@/db/seed";
import { sendDueRecaps } from "@/features/after-the-dive/recap";
import { sendStaleRollCallAlerts } from "@/features/boarding/roll-call-alerts";
import { sendSeatSoldAlerts } from "@/features/bookings/seat-sold-alerts";
import { sendDueHowItWentEmails } from "@/features/day/how-it-went";
import { sendDueServiceReminders } from "@/features/gear/work-order-follow-up";
import { sendTrailingDeskPings } from "@/features/messages/desk-pings";
import { sendDueReminders } from "@/features/messages/reminders";
import { sendDueMonthEndEmails } from "@/features/money/bookkeeper";
import { sendDueCheckoutRecoveries } from "@/features/money/checkout-recovery";
import { grantBuddyCredits } from "@/features/money/trip-credit";
import { sentry } from "@/features/platform/sentry-server";
import { sendDueWeeklyDigests } from "@/features/reports/weekly-digest";
import { marineLifeNamesIn } from "@/i18n/marine-life-labels";
import { errorClassToken, errorCodeToken } from "@/lib/platform/error-token";
import { isOneOf } from "@/lib/platform/is-one-of";
import { log } from "@/lib/platform/log";
import { sweepMinimumSeats } from "./minimum-seats";

/**
 * Every shop cadence, every three hours: shop work decided in each shop's own day. Platform cadences stay their own UTC routes.
 * Each scan is isolated: a throw goes to Sentry under its `cron_scan` tag, logs `cron_shop_tick.scan_failed`, and answers `null`, so one broken scan never costs another. Health also fails when a missing-diver report is untold half an hour after filing (`shopTickIsHealthy`). One instant per tick.
 */
export const SHOP_TICK_SCANS = [
  "demo-boats-at-sea",
  "group-holds",
  "minimum-seats",
  "trip-reminders",
  "checkout-recovery",
  "message-queue",
  "service-reminders",
  "recaps",
  "how-it-went",
  "crew-notices",
  "roll-call-alerts",
  "missing-diver-alerts",
  "desk-pings",
  "seat-sold-alerts",
  "dock-observations",
  "package-gifts",
  "buddy-credits",
  "weekly-digest",
  "bookkeeper-month-end",
] as const;

export type ShopTickScan = (typeof SHOP_TICK_SCANS)[number];

export function isShopTickScan(value: string): value is ShopTickScan {
  return isOneOf(SHOP_TICK_SCANS, value);
}

const PASSES = {
  "group-holds": (db, now) => expireGroupHolds(db, now),
  // Demo boats past their return come home first: an open count read as divers lost at sea, and the roll-call alert must not read a demo boat overdue.
  "demo-boats-at-sea": (db, now) => bringDemoBoatsAtSeaHome(db, now),
  // ADR 20260813-minimum-head-count-departures.
  "minimum-seats": (db, now) => sweepMinimumSeats(db, now),
  "trip-reminders": (db, now) => sendDueReminders(db, { now }),
  // ADR 20260726-abandoned-checkout-recovery.
  "checkout-recovery": (db, now) => sendDueCheckoutRecoveries(db, { now }),
  "message-queue": (db, now) => drainNotificationRetries(db, { now }),
  "service-reminders": (db, now) => sendDueServiceReminders(db, { now }),
  // Never before four hours.
  recaps: (db, now) => sendDueRecaps(db, { marineLifeNamesIn, now }),
  "how-it-went": (db, now) => sendDueHowItWentEmails(db, { now }),
  "crew-notices": (db, now) => sendDueCrewNotices(db, { now }),
  "roll-call-alerts": (db, now) => sendStaleRollCallAlerts(db, { now }),
  "missing-diver-alerts": (db, now) => sendMissingDiverAlerts(db, { now }),
  "desk-pings": (db, now) => sendTrailingDeskPings(db, { now }),
  "seat-sold-alerts": (db, now) => sendSeatSoldAlerts(db, { now }),
  // A dock sighting the tap could not settle at once.
  "dock-observations": (db, now) => settleOpenBoardingObservations(db, { now }),
  // On the chosen date, in the shop's zone and send window.
  "package-gifts": (db, now) => sendDuePackageGifts(db, { now }),
  "buddy-credits": (db, now) => grantBuddyCredits(db, { now }),
  "weekly-digest": (db, now) => sendDueWeeklyDigests(db, { now }),
  "bookkeeper-month-end": (db, now) => sendDueMonthEndEmails(db, { now }),
} satisfies Record<ShopTickScan, (db: AppDb, now: Date) => Promise<unknown>>;

type ScanResults = { [Scan in ShopTickScan]: Awaited<ReturnType<(typeof PASSES)[Scan]>> };

const RUNS: { [Scan in ShopTickScan]: (db: AppDb, now: Date) => Promise<ScanResults[Scan]> } =
  PASSES;

export type ShopTickSummary = { [Scan in ShopTickScan]?: ScanResults[Scan] | null };

async function runScan<Scan extends ShopTickScan>(
  scan: Scan,
  db: AppDb,
  now: Date,
): Promise<ScanResults[Scan] | null> {
  try {
    return await RUNS[scan](db, now);
  } catch (error) {
    await sentry.captureException(error, {
      tags: { cron_scan: scan.replaceAll("-", "_") },
    });
    log("cron_shop_tick.scan_failed", "error", {
      scan,
      errorClass: errorClassToken(error),
      errorCode: errorCodeToken(error),
    });
    return null;
  }
}

/** In order before the rest: demo boats come home before any alert reads them overdue, and a minimum-head-count cancel commits before reminders say "see you tomorrow". */
const RUN_FIRST: readonly ShopTickScan[] = ["demo-boats-at-sea", "minimum-seats"];

const RUN_LAST: readonly ShopTickScan[] = ["weekly-digest", "bookkeeper-month-end"];

export async function runShopTick(
  db: AppDb,
  now: Date,
  scans: readonly ShopTickScan[] = SHOP_TICK_SCANS,
): Promise<ShopTickSummary> {
  const summary: ShopTickSummary = {};
  const record = async <Scan extends ShopTickScan>(scan: Scan) => {
    summary[scan] = await runScan(scan, db, now);
  };
  for (const scan of RUN_FIRST) if (scans.includes(scan)) await record(scan);
  const between = scans.filter((scan) => !RUN_FIRST.includes(scan) && !RUN_LAST.includes(scan));
  await Promise.all(between.map(record));
  await Promise.all(scans.filter((scan) => RUN_LAST.includes(scan)).map(record));
  return summary;
}

/** False pages someone. */
export function shopTickIsHealthy(summary: ShopTickSummary): boolean {
  const ran = Object.values(summary);
  if (ran.some((result) => result === null)) return false;
  return (summary["missing-diver-alerts"]?.overdue ?? 0) === 0;
}
