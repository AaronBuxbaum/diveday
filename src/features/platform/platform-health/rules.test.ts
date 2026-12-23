import { describe, expect, it } from "vitest";
import { SCHEDULED_JOBS } from "@/lib/platform/deployment-config";
import {
  cronAllowance,
  cronSignalId,
  DAY,
  isPlatformOwner,
  PLATFORM_SIGNALS,
  platformHealth,
  type StoredSignal,
} from "./rules";

const NOW = new Date("2026-12-21T12:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const NAMES = SCHEDULED_JOBS.map(({ name }) => name);

function signal(id: string, over: Partial<StoredSignal> = {}): StoredSignal {
  return { id, ok: true, asOf: NOW, count: null, reason: null, checkedAt: NOW, ...over };
}
const ALL_FINE = [
  ...PLATFORM_SIGNALS.map((id) => signal(id)),
  ...NAMES.map((name) => signal(cronSignalId(name))),
];
const withRow = (row: StoredSignal) => [...ALL_FINE.filter(({ id }) => id !== row.id), row];

describe("platformHealth", () => {
  it("is all green when every signal and every scheduled job is fine", () => {
    const health = platformHealth(ALL_FINE, NOW);
    expect(health.red).toBe(0);
    expect(health.checkedAt).toEqual(NOW);
    expect(health.crons.map((row) => row.name)).toEqual(NAMES);
  });

  it("is red, never green, for everything nobody has read", () => {
    const health = platformHealth([], NOW);
    expect(health.red).toBe(PLATFORM_SIGNALS.length + NAMES.length);
    expect(health.checkedAt).toBeNull();
    expect(health.signals.every((row) => !row.ok && row.reason === "never")).toBe(true);
  });

  it("leaves out a job whose feature is not set up", () => {
    const health = platformHealth(
      ALL_FINE.filter(({ id }) => id !== cronSignalId("wallet-passes")),
      NOW,
      ["wallet-passes"],
    );
    expect(health.red).toBe(0);
    expect(health.crons.map((row) => row.name)).not.toContain("wallet-passes");
  });

  it("stops trusting a green reading once the weekly read has stopped", () => {
    const health = platformHealth(
      withRow(signal("sentry_issues", { count: 0, checkedAt: ago(9) })),
      NOW,
    );
    expect(health.red).toBe(1);
    expect(health.signals.find((row) => row.id === "sentry_issues")).toMatchObject({
      ok: false,
      reason: "late",
    });
  });

  it("turns a scheduled job red once it is overdue by its own schedule", () => {
    const daily = platformHealth(
      withRow(signal(cronSignalId("founder-metrics"), { asOf: ago(2) })),
      NOW,
    );
    expect(daily.crons.find((row) => row.name === "founder-metrics")).toMatchObject({
      ok: false,
      reason: "late",
      date: ago(2),
    });
    const weekly = platformHealth(
      withRow(signal(cronSignalId("platform-health"), { asOf: ago(2) })),
      NOW,
    );
    expect(weekly.red).toBe(0);
  });
});

it.each([
  ["7 11 * * *", 1],
  ["37 10 * * 1", 7],
  ["0 6 1 * *", 31],
  ["0 6 * * 1-5", 5],
  ["0 6 */2 * *", 2],
  ["7 */6 * * *", 0.25],
  ["*/15 * * * *", 1],
])("allows %s its longest quiet stretch, %s days, and four hours", (schedule, days) => {
  expect(cronAllowance(schedule)).toBe(days * DAY + DAY / 6);
});

describe("isPlatformOwner", () => {
  const owner = { email: "Founder@example.test", emailVerified: true };

  it("is the confirmed account at the digest's address", () => {
    expect(isPlatformOwner(owner, "founder@example.test")).toBe(true);
  });

  it.each([
    ["no address is set", owner, null],
    ["the address is empty", { email: "", emailVerified: true }, ""],
    ["nobody confirmed the mailbox", { ...owner, emailVerified: false }, "founder@example.test"],
    ["it is somebody else", { ...owner, email: "other@example.test" }, "founder@example.test"],
    ["there is no account", null, "founder@example.test"],
  ])("refuses when %s", (_name, account, address) => {
    expect(isPlatformOwner(account, address)).toBe(false);
  });
});
