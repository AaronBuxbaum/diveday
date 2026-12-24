import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/messages/x.ts";
const lint = (body, file = FILE) => refusals({ [file]: `${body}\n` }, "leaseColumn");

describe("leaseColumn", () => {
  it.each([
    ["lt", "export const q = (t, now) => lt(t.lockedUntil, now);"],
    ["lte", "export const q = (t, now) => lte(t.leaseUntil, now);"],
    ["gt", "export const q = (t, now) => gt(t.flySafeCorrectionLeaseUntil, now);"],
    ["isNull", "export const q = (t) => isNull(t.lockedUntil);"],
  ])("refuses a hand-written %s on a lease column", (_name, body) => {
    expect(lint(body)).toHaveLength(1);
  });

  it.each([
    ["the helper", "export const q = (lease, now) => leaseFree(lease, now);"],
    ["another column", "export const q = (t, now) => lte(t.nextAttemptAt, now);"],
    ["a retention clock", "export const q = (t) => isNotNull(t.leaseUntil);"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("leaves the helper's own file and tests alone", () => {
    const body = "export const q = (t, now) => lte(t.leaseUntil, now);";
    expect(lint(body, "src/db/platform/lease.ts")).toEqual([]);
    expect(lint(body, "src/db/messages/x.test.ts")).toEqual([]);
  });
});
