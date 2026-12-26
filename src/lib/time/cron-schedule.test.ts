import { describe, expect, expectTypeOf, it } from "vitest";
import { notificationIsQueueable } from "@/lib/messages/notifications/kind-policy";
import { sampleNotification } from "@/test/notification-samples";
import deployed from "../../../config/crons.json";
import { DAY_MS, HOUR_MS } from "./clock";
import {
  type CronId,
  cronSchedule,
  nextShopTickAtOrAfter,
  SHOP_TICK_INTERVAL_MS,
  shopTicksWithin,
} from "./cron-schedule";

const deployedCrons = () =>
  Object.entries(deployed.crons).map(([id, schedule]) => ({ path: `/api/cron/${id}`, schedule }));

const hoursOf = (field: string): number[] => {
  if (field === "*") return Array.from({ length: 24 }, (_, hour) => hour);
  const step = /^\*\/(\d+)$/.exec(field);
  if (step) return Array.from({ length: 24 }, (_, hour) => hour).filter((h) => h % +step[1] === 0);
  if (!/^\d+(,\d+)*$/.test(field)) throw new Error(`cannot read the hour field "${field}"`);
  return field.split(",").map(Number);
};

describe("the daily tick", () => {
  const LONGEST_WAIT_DAYS = {
    reminders: 1,
    "shop-tick": 1,
    usage: 1,
    retention: 1,
    "dietary-retention": 1,
    "waiver-seals": 1,
    "backup-export": 7,
    "platform-backup": 7,
    "trip-series": 1,
    "demo-refresh": 1,
    integrations: 1,
    "platform-health": 7,
    "founder-metrics": 1,
    "pricing-volume": 2,
    "wallet-passes": 1,
  } satisfies Record<CronId, number>;

  const runsOn = (day: Date, schedule: string): boolean => {
    const [, , dayOfMonth, month, weekday] = schedule.split(" ");
    const covers = (field: string, value: number) =>
      field === "*" ||
      field.split(",").some((part) => {
        const [from, to = from] = part.split("-").map(Number);
        return value >= from && value <= to;
      });
    return (
      covers(dayOfMonth, day.getUTCDate()) &&
      covers(month, day.getUTCMonth() + 1) &&
      covers(weekday, day.getUTCDay())
    );
  };

  it.each(Object.entries(LONGEST_WAIT_DAYS))(
    "never leaves %s longer than %i days between runs",
    (id, longest) => {
      const schedule = deployedCrons().find((cron) => cron.path === `/api/cron/${id}`)?.schedule;
      const start = Date.UTC(2026, 0, 1);
      const ran = Array.from({ length: 400 }, (_, day) => day).filter((day) =>
        runsOn(new Date(start + day * DAY_MS), schedule ?? "0 0 31 2 *"),
      );
      expect(ran.length).toBeGreaterThan(1);
      expect(Math.max(...ran.slice(1).map((day, at) => day - ran[at]))).toBe(longest);
    },
  );

  it("serves every shop cadence from the one tick, not a route of its own", () => {
    // Folded into the shop tick; a route coming back would be a
    // second schedule for a shop's day.
    for (const retired of [
      "trip-reminders",
      "recaps",
      "minimum-seats",
      "crew-notices",
      "desk-pings",
      "weekly-digest",
      "bookkeeper",
    ]) {
      expect(deployedCrons().some((cron) => cron.path === `/api/cron/${retired}`)).toBe(false);
    }
  });

  /**
   * **Few database wakes, each one shared.** A serverless Postgres compute
   * sleeps after five idle minutes and bills for the time it is awake. The
   * sub-daily passes (the shop tick, the integrations drain,
   * wallet passes) ride the same few hours, each at its own minute,
   * and the dailies take their own hours, so a day wakes the compute a
   * bounded number of times. Raising a cadence back is a product and cost
   * call, so it starts here.
   */
  const minutesIn = (hour: number) =>
    deployedCrons()
      .filter((cron) => hoursOf(cron.schedule.split(" ")[1]).includes(hour))
      .flatMap((cron) => cron.schedule.split(" ")[0].split(","))
      .map(Number)
      .sort((a, b) => a - b);

  it("gives every pass in an hour its own minute", () => {
    for (let hour = 0; hour < 24; hour += 1) {
      const minutes = minutesIn(hour);
      expect(new Set(minutes).size, `hour ${hour}: ${minutes.join(", ")}`).toBe(minutes.length);
    }
  });

  it("keeps every pass in an hour within five minutes of the one before, so one wake serves them", () => {
    for (let hour = 0; hour < 24; hour += 1) {
      const minutes = minutesIn(hour);
      for (let index = 1; index < minutes.length; index += 1) {
        expect(
          minutes[index] - minutes[index - 1],
          `hour ${hour}: ${minutes.join(", ")}`,
        ).toBeLessThan(5);
      }
    }
  });

  it("wakes the database in at most thirteen hours of the day", () => {
    const awake = new Set(deployedCrons().flatMap((cron) => hoursOf(cron.schedule.split(" ")[1])));
    expect(awake.size).toBeLessThanOrEqual(13);
  });

  it("wakes no pass more often than daily without a reason written here", () => {
    // Adding a route is a product and operations change: each allowed one keeps a promise a daily
    // UTC hour cannot.
    const SUB_DAILY_ALLOWED = new Set([
      // shop-tick: every shop cadence (src/features/platform/shop-tick), each a promise
      // a fixed UTC hour cannot keep across zones: the minimum-head-count
      // decision at the moment printed on the booking page (ADR
      // 20260813-minimum-head-count-departures); a reminder inside the shop's
      // own daytime; a recap never before four hours and normally
      // within an hour after; crew hearing about tomorrow's boat today (ADR
      // 20261009-crew-hear-about-their-boats); the desk's trailing catch-up
      //. It is also the one drain of the notification queue.
      "/api/cron/shop-tick",
      "/api/cron/integrations",
      // Wallet: pushes changed passes on the shop tick's wake. Credential-gated
      // APNs/object updates never drain the generic notification retry queue.
      "/api/cron/wallet-passes",
    ]);
    const subDaily = deployedCrons().filter((cron) => {
      const [minute, hour] = cron.schedule.split(" ");
      return minute.includes("/") || minute === "*" || hour.includes("/") || hour === "*";
    });
    expect(subDaily.filter((cron) => !SUB_DAILY_ALLOWED.has(cron.path))).toEqual([]);
  });

  /**
   * The kinds the shop tick retries itself (every pass re-sends a reminder or recap with no `sent`
   * row) never write a queue row: one on top was sent again after the boat left. Driven end to end
   * in `src/features/messages/reminders.test.ts`.
   */
  it("keeps the kinds the shop tick retries itself off the queue", () => {
    for (const kind of ["trip_reminder_7d", "trip_reminder_24h", "trip_recap"] as const) {
      expect(notificationIsQueueable(sampleNotification(kind))).toBe(false);
    }
  });
});

describe("cronSchedule", () => {
  it("takes only an id that config/crons.json schedules", () => {
    expectTypeOf<"shop-tick">().toExtend<CronId>();
    expectTypeOf<"no-such-cron">().not.toExtend<CronId>();
    expect(cronSchedule("shop-tick")).toBe(deployed.crons["shop-tick"]);
  });
});

describe("nextShopTickAtOrAfter", () => {
  it.each([
    ["2026-08-06T15:00:05.000Z", "2026-08-06T18:00:00.000Z"],
    ["2026-08-06T15:00:00.000Z", "2026-08-06T15:00:00.000Z"],
    ["2026-08-06T15:00:00.001Z", "2026-08-06T18:00:00.000Z"],
    ["2026-12-31T21:30:00.000Z", "2027-01-01T00:00:00.000Z"],
  ])("answers %s with %s", (instant, tick) => {
    expect(nextShopTickAtOrAfter(new Date(instant)).toISOString()).toBe(tick);
  });

  it("lands on the deployed schedule, less than one interval away, whatever the time of day", () => {
    const hours = hoursOf(cronSchedule("shop-tick").split(" ")[1]);
    expect(hours).toHaveLength(DAY_MS / SHOP_TICK_INTERVAL_MS);
    for (let minute = 0; minute < 24 * 60; minute += 7) {
      const instant = new Date(Date.UTC(2026, 7, 6) + minute * 60_000);
      const tick = nextShopTickAtOrAfter(instant);
      expect(hours).toContain(tick.getUTCHours());
      expect(tick.getUTCMinutes()).toBe(0);
      expect(tick.getTime() - instant.getTime()).toBeGreaterThanOrEqual(0);
      expect(tick.getTime() - instant.getTime()).toBeLessThan(SHOP_TICK_INTERVAL_MS);
    }
  });
});

describe("shopTicksWithin", () => {
  it("counts whole ticks inside a wall-clock budget", () => {
    expect(shopTicksWithin(3 * DAY_MS)).toBe(24);
    expect(shopTicksWithin(7 * HOUR_MS)).toBe(2);
  });

  it("never reports zero ticks, so a short budget still gets one try", () => {
    expect(shopTicksWithin(0)).toBe(1);
    expect(shopTicksWithin(60_000)).toBe(1);
  });
});
