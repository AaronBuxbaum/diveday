import { beforeEach, describe, expect, it, vi } from "vitest";
import "@/test/fake-sentry";
import { getDb } from "@/db/client";
import "@/test/harness";
import { marineLifeNamesIn } from "@/i18n/marine-life-labels";
import { SENTINEL_DB } from "@/test/sentinel-db";

vi.mock("@/db/bookings/bookings", () => ({ expireGroupHolds: vi.fn() }));
vi.mock("@/db/seed/boat-at-sea", () => ({ bringDemoBoatsAtSeaHome: vi.fn() }));
vi.mock("@/db/trips/trips", () => ({
  cancelDeparturesBelowMinimum: vi.fn(),
  listMinimumNotMetRecipients: vi.fn(),
  listUntoldMinimumCallOffs: vi.fn(async () => []),
}));
vi.mock("@/features/messages/reminders", () => ({ sendDueReminders: vi.fn() }));
vi.mock("@/features/money/checkout-recovery/store", () => ({
  sendDueCheckoutRecoveries: vi.fn(),
}));
vi.mock("@/db/messages/notifications", () => ({ drainNotificationRetries: vi.fn() }));
vi.mock("@/features/gear/work-order-follow-up/store", () => ({
  sendDueServiceReminders: vi.fn(),
}));
vi.mock("@/features/after-the-dive/recap/recap-send.store", () => ({ sendDueRecaps: vi.fn() }));
vi.mock("@/features/day/how-it-went/email", () => ({ sendDueHowItWentEmails: vi.fn() }));
vi.mock("@/db/crew-and-boats/crew-notices", () => ({ sendDueCrewNotices: vi.fn() }));
vi.mock("@/features/boarding/roll-call-alerts/store", () => ({
  sendStaleRollCallAlerts: vi.fn(),
}));
vi.mock("@/db/boarding/missing-diver-alerts", () => ({ sendMissingDiverAlerts: vi.fn() }));
vi.mock("@/features/messages/desk-pings", () => ({ sendTrailingDeskPings: vi.fn() }));
vi.mock("@/features/bookings/seat-sold-alerts", () => ({ sendSeatSoldAlerts: vi.fn() }));
vi.mock("@/db/boarding/boarding-observations", () => ({ settleOpenBoardingObservations: vi.fn() }));
vi.mock("@/db/money/package-gifts", () => ({ sendDuePackageGifts: vi.fn() }));
vi.mock("@/features/money/trip-credit", () => ({ grantBuddyCredits: vi.fn() }));
vi.mock("@/features/reports/weekly-digest", () => ({ sendDueWeeklyDigests: vi.fn() }));
vi.mock("@/features/money/bookkeeper", () => ({ sendDueMonthEndEmails: vi.fn() }));

import * as Sentry from "@sentry/nextjs";
import { settleOpenBoardingObservations } from "@/db/boarding/boarding-observations";
import {
  type MissingDiverAlertSummary,
  sendMissingDiverAlerts,
} from "@/db/boarding/missing-diver-alerts";
import { expireGroupHolds } from "@/db/bookings/bookings";
import { sendDueCrewNotices } from "@/db/crew-and-boats/crew-notices";
import { drainNotificationRetries } from "@/db/messages/notifications";
import { sendDuePackageGifts } from "@/db/money/package-gifts";
import { bringDemoBoatsAtSeaHome } from "@/db/seed/boat-at-sea";
import { cancelDeparturesBelowMinimum } from "@/db/trips/trips";
import {
  type RecapRunSummary,
  sendDueRecaps,
} from "@/features/after-the-dive/recap/recap-send.store";
import {
  type StaleRollCallSummary,
  sendStaleRollCallAlerts,
} from "@/features/boarding/roll-call-alerts/store";
import { sendSeatSoldAlerts } from "@/features/bookings/seat-sold-alerts";
import { sendDueHowItWentEmails } from "@/features/day/how-it-went/email";
import {
  type ServiceReminderRunSummary,
  sendDueServiceReminders,
} from "@/features/gear/work-order-follow-up/store";
import { sendTrailingDeskPings } from "@/features/messages/desk-pings";
import { type ReminderRunSummary, sendDueReminders } from "@/features/messages/reminders";
import { sendDueMonthEndEmails } from "@/features/money/bookkeeper";
import {
  type CheckoutRecoveryRunSummary,
  sendDueCheckoutRecoveries,
} from "@/features/money/checkout-recovery/store";
import { grantBuddyCredits } from "@/features/money/trip-credit";
import { sendDueWeeklyDigests } from "@/features/reports/weekly-digest";
import { nowDate } from "@/lib/time/clock";
import { SHOP_TICK_CRONTAB } from "@/lib/time/cron-schedule";
import { GET } from "./route";

const secret = "cron-test-secret";
const FAKE_DB = SENTINEL_DB;

const NO_DEPARTURE_BELOW_MINIMUM: Awaited<ReturnType<typeof cancelDeparturesBelowMinimum>> = {
  considered: 0,
  cancelled: [],
  deferred: 0,
};
const NO_REMINDER_DUE: ReminderRunSummary = {
  scanned: 0,
  sent: 0,
  skipped: 0,
  held: 0,
  identityHeld: 0,
  settled: 0,
  failed: 0,
};
const ONE_REMINDER_SENT: ReminderRunSummary = { ...NO_REMINDER_DUE, scanned: 1, sent: 1 };
const ONE_RECOVERY_SENT: CheckoutRecoveryRunSummary = {
  scanned: 1,
  sent: 1,
  resolved: 0,
  cancelled: 0,
  departed: 0,
  settled: 0,
  unreconciled: 0,
  optedOut: 0,
  unaddressable: 0,
  failed: 0,
  deferred: 0,
  switchedOff: 0,
};
const NO_SERVICE_REMINDER_DUE: ServiceReminderRunSummary = {
  scanned: 0,
  sent: 0,
  held: 0,
  skipped: 0,
  optedOut: 0,
  noContact: 0,
  failed: 0,
};
const TWO_RECAPS_SENT: RecapRunSummary = {
  scanned: 2,
  sent: 2,
  skipped: 0,
  held: 0,
  failed: 0,
  optedOut: 0,
};
const NO_STALE_ROLL_CALL: StaleRollCallSummary = {
  checked: 0,
  alerted: 0,
  emails: 0,
  shoreEmails: 0,
  pushes: 0,
  released: 0,
};
const NO_MISSING_DIVER: MissingDiverAlertSummary = {
  checked: 0,
  alerted: 0,
  emails: 0,
  texts: 0,
  pushes: 0,
  released: 0,
  overdue: 0,
  allClearsRetried: 0,
};

function cronRequest(query = "", authorization: string | null = `Bearer ${secret}`) {
  const headers: Record<string, string> = {};
  if (authorization !== null) headers.authorization = authorization;
  return new Request(`http://localhost/api/cron/shop-tick${query}`, { headers });
}

const ALL_SCANS = [
  bringDemoBoatsAtSeaHome,
  expireGroupHolds,
  cancelDeparturesBelowMinimum,
  sendDueReminders,
  sendDueCheckoutRecoveries,
  drainNotificationRetries,
  sendDueServiceReminders,
  sendDueRecaps,
  sendDueHowItWentEmails,
  sendDueCrewNotices,
  sendStaleRollCallAlerts,
  sendMissingDiverAlerts,
  sendTrailingDeskPings,
  sendSeatSoldAlerts,
  settleOpenBoardingObservations,
  sendDuePackageGifts,
  grantBuddyCredits,
  sendDueWeeklyDigests,
  sendDueMonthEndEmails,
] as const;

function lastCheckInStatus() {
  const calls = vi.mocked(Sentry.captureCheckIn).mock.calls;
  const last = calls.at(-1);
  return last?.[0].status;
}

beforeEach(() => {
  vi.stubEnv("CRON_SECRET", secret);
  vi.mocked(getDb).mockReset().mockResolvedValue(FAKE_DB);
  vi.mocked(bringDemoBoatsAtSeaHome).mockReset().mockResolvedValue(0);
  vi.mocked(expireGroupHolds).mockReset().mockResolvedValue(0);
  vi.mocked(cancelDeparturesBelowMinimum).mockReset().mockResolvedValue(NO_DEPARTURE_BELOW_MINIMUM);
  vi.mocked(sendDueReminders).mockReset().mockResolvedValue(ONE_REMINDER_SENT);
  vi.mocked(sendDueCheckoutRecoveries).mockReset().mockResolvedValue(ONE_RECOVERY_SENT);
  vi.mocked(drainNotificationRetries)
    .mockReset()
    .mockResolvedValue({
      scanned: 0,
      sent: 0,
      queued: 0,
      failed: 0,
      held: { sent: 0, failed: 0 },
    });
  vi.mocked(sendDueServiceReminders).mockReset().mockResolvedValue(NO_SERVICE_REMINDER_DUE);
  vi.mocked(sendDueRecaps).mockReset().mockResolvedValue(TWO_RECAPS_SENT);
  vi.mocked(sendDueHowItWentEmails)
    .mockReset()
    .mockResolvedValue({ checked: 0, sent: 0, emails: 0, released: 0 });
  vi.mocked(sendDueCrewNotices)
    .mockReset()
    .mockResolvedValue({ settled: 0, sent: 0, failed: 0, quiet: 0 });
  vi.mocked(sendStaleRollCallAlerts).mockReset().mockResolvedValue(NO_STALE_ROLL_CALL);
  vi.mocked(sendMissingDiverAlerts).mockReset().mockResolvedValue(NO_MISSING_DIVER);
  vi.mocked(sendTrailingDeskPings).mockReset().mockResolvedValue({ shops: 0, sent: 0, failed: 0 });
  vi.mocked(sendSeatSoldAlerts)
    .mockReset()
    .mockResolvedValue({ shops: 0, sent: 0, failed: 0, seats: 0 });
  vi.mocked(sendDuePackageGifts).mockReset().mockResolvedValue({ sent: 0, failed: 0 });
  vi.mocked(grantBuddyCredits).mockReset().mockResolvedValue({ granted: 0, busy: 0, skipped: 0 });
  vi.mocked(sendDueWeeklyDigests).mockReset().mockResolvedValue({
    shopsDue: 0,
    sent: 0,
    alreadySent: 0,
    failed: 0,
    quietShops: 0,
    shopErrors: 0,
  });
  vi.mocked(sendDueMonthEndEmails)
    .mockReset()
    .mockResolvedValue({ due: 0, sent: 0, alreadySent: 0, failed: 0, skipped: 0, setterLapsed: 0 });
  vi.mocked(Sentry.captureCheckIn).mockClear().mockReturnValue("check-in-id");
  vi.mocked(Sentry.captureException).mockClear();
});

describe("GET /api/cron/shop-tick", () => {
  it("fails closed until the cron secret is configured and presented, and runs nothing", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(cronRequest())).status).toBe(503);

    vi.stubEnv("CRON_SECRET", secret);
    expect((await GET(cronRequest("", null))).status).toBe(401);
    expect((await GET(cronRequest("", "Bearer wrong"))).status).toBe(401);
    for (const scan of ALL_SCANS) expect(scan).not.toHaveBeenCalled();
    expect(Sentry.captureCheckIn).not.toHaveBeenCalled();
  });

  it("checks in to one monitor on the deployed hourly schedule", async () => {
    const response = await GET(cronRequest());
    expect(response.status).toBe(200);
    expect(Sentry.captureCheckIn).toHaveBeenCalledWith(
      { monitorSlug: "diveday-shop-tick", status: "in_progress" },
      expect.objectContaining({ schedule: { type: "crontab", value: SHOP_TICK_CRONTAB } }),
    );
    expect(lastCheckInStatus()).toBe("ok");
  });

  it("runs every scan once, at one instant", async () => {
    const body = await (await GET(cronRequest())).json();
    for (const scan of ALL_SCANS) expect(scan).toHaveBeenCalledTimes(1);
    const now = nowDate();
    expect(sendDueReminders).toHaveBeenCalledWith(FAKE_DB, { now });
    expect(sendDueCheckoutRecoveries).toHaveBeenCalledWith(FAKE_DB, { now });
    expect(sendDueRecaps).toHaveBeenCalledWith(FAKE_DB, { marineLifeNamesIn, now });
    expect(sendMissingDiverAlerts).toHaveBeenCalledWith(FAKE_DB, { now });
    expect(bringDemoBoatsAtSeaHome).toHaveBeenCalledWith(FAKE_DB, now);
    expect(expireGroupHolds).toHaveBeenCalledWith(FAKE_DB, now);
    expect(body["group-holds"]).toBe(0);
    expect(body.recaps).toEqual(TWO_RECAPS_SENT);
    expect(body["trip-reminders"]).toEqual(ONE_REMINDER_SENT);
  });

  it("brings the demo boats home before any other scan reads the day", async () => {
    const order: string[] = [];
    vi.mocked(bringDemoBoatsAtSeaHome).mockImplementation(async () => {
      order.push("demo");
      return 1;
    });
    vi.mocked(sendStaleRollCallAlerts).mockImplementation(async () => {
      order.push("roll-call");
      return NO_STALE_ROLL_CALL;
    });
    await GET(cronRequest());
    expect(order).toEqual(["demo", "roll-call"]);
  });

  it("isolates a failing scan: the others still run, and the check-in is an error", async () => {
    const failure = new Error("provider down for diver@example.com");
    vi.mocked(sendDueRecaps).mockRejectedValue(failure);
    const response = await GET(cronRequest());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.recaps).toBeNull();
    expect(body["trip-reminders"]).toEqual(ONE_REMINDER_SENT);
    expect(sendMissingDiverAlerts).toHaveBeenCalledTimes(1);
    // The real error, message and stack, so the report can be read.
    expect(Sentry.captureException).toHaveBeenCalledWith(failure, {
      tags: { cron_scan: "recaps" },
    });
    expect(lastCheckInStatus()).toBe("error");
  });

  it("logs a failed reminder's error class and SQLSTATE without its private message", async () => {
    const output = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("query included diver@example.com", {
      cause: Object.assign(new Error("private bound parameters"), { code: "23505" }),
    });
    vi.mocked(sendDueReminders).mockRejectedValue(failure);
    await GET(cronRequest());
    const lines = output.mock.calls.map(([line]) => JSON.parse(String(line)));
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "cron_shop_tick.scan_failed",
        scan: "trip-reminders",
        errorClass: "Error",
        errorCode: "23505",
      }),
    );
    expect(JSON.stringify(lines)).not.toMatch(/diver@example.com|private bound parameters/);
    expect(lastCheckInStatus()).toBe("error");
  });

  it("pages when a filed missing-diver report is still untold, even though every scan ran", async () => {
    vi.mocked(sendMissingDiverAlerts).mockResolvedValue({
      ...NO_MISSING_DIVER,
      checked: 1,
      overdue: 1,
    });
    expect((await GET(cronRequest())).status).toBe(200);
    expect(lastCheckInStatus()).toBe("error");
  });

  it("decides the minimum head count before any reminder reads the day", async () => {
    const order: string[] = [];
    vi.mocked(cancelDeparturesBelowMinimum).mockImplementation(async () => {
      await Promise.resolve();
      order.push("minimum-seats");
      return { ...NO_DEPARTURE_BELOW_MINIMUM, considered: 1 };
    });
    vi.mocked(sendDueReminders).mockImplementation(async () => {
      order.push("reminders");
      return NO_REMINDER_DUE;
    });
    await GET(cronRequest());
    expect(order).toEqual(["minimum-seats", "reminders"]);
  });

  it("starts the weekly and month-end mail only after every other scan has finished", async () => {
    const order: string[] = [];
    vi.mocked(sendMissingDiverAlerts).mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push("missing-diver");
      return NO_MISSING_DIVER;
    });
    vi.mocked(sendDueWeeklyDigests).mockImplementation(async () => {
      order.push("weekly");
      throw new Error("mail run failed");
    });
    await GET(cronRequest());
    expect(order).toEqual(["missing-diver", "weekly"]);
  });

  it("runs only the named scans when asked, and never checks in to the hourly monitor", async () => {
    const body = await (await GET(cronRequest("?scan=minimum-seats&scan=recaps"))).json();
    expect(cancelDeparturesBelowMinimum).toHaveBeenCalledTimes(1);
    expect(sendDueRecaps).toHaveBeenCalledTimes(1);
    expect(sendDueReminders).not.toHaveBeenCalled();
    expect(bringDemoBoatsAtSeaHome).not.toHaveBeenCalled();
    expect(Object.keys(body).sort()).toEqual(["minimum-seats", "recaps"]);
    expect(Sentry.captureCheckIn).not.toHaveBeenCalled();
  });

  it("runs a repeated scan name once", async () => {
    await GET(cronRequest("?scan=recaps&scan=recaps"));
    expect(sendDueRecaps).toHaveBeenCalledTimes(1);
  });

  it("refuses a named rerun without the cron secret", async () => {
    expect((await GET(cronRequest("?scan=recaps", null))).status).toBe(401);
    expect(sendDueRecaps).not.toHaveBeenCalled();
  });

  it("answers an unknown scan name with 400 before anything runs, and pages no one", async () => {
    const response = await GET(cronRequest("?scan=recaps&scan=recap"));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "unknown_scan", unknown: ["recap"] });
    for (const scan of ALL_SCANS) expect(scan).not.toHaveBeenCalled();
    expect(Sentry.captureCheckIn).not.toHaveBeenCalled();
  });
});
