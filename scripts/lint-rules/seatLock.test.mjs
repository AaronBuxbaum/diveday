import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/boarding/new-writer.ts";
const IMPORTS = `import { bookings, includingDeleted, peopleWithRemoved, tripsWithDeleted } from "@/db/schema";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "seatLock");

describe("seatLock", () => {
  it.each([
    ["a seat for update", `export const q = (tx) => tx.select().from(bookings).for("update");`],
    [
      "a seat for no key update",
      `export const q = (tx) => tx.select().from(bookings).limit(1).for("no key update", { noWait: true });`,
    ],
    [
      "a deleted-inclusive seat",
      `export const q = (tx) => tx.select().from(includingDeleted(bookings)).for("update");`,
    ],
    [
      "a seat joined into a lock that names no table",
      `export const q = (tx) => tx.select().from(peopleWithRemoved).innerJoin(bookings, undefined).for("update");`,
    ],
    [
      "a seat named by of",
      `export const q = (tx) => tx.select().from(tripsWithDeleted).innerJoin(bookings, undefined).for("update", { of: bookings });`,
    ],
    [
      "a seat among several of",
      `export const q = (tx) => tx.select().from(bookings).for("update", { of: [bookings, peopleWithRemoved] });`,
    ],
    [
      "a built query locked later",
      `export const q = (query) => query.for("update", { of: bookings });`,
    ],
  ])("refuses %s outside the door", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it("names the door in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const q = (tx) => tx.select().from(bookings).for("update");\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "seatLock");
    expect(refusal?.message).toMatch(/lockSeat\(tx, \{ shopId, bookingId \}\).*lockSeatRows/s);
  });

  it.each([
    [
      "a lock of the person alone",
      `export const q = (tx) => tx.select().from(bookings).innerJoin(peopleWithRemoved, undefined).for("update", { of: peopleWithRemoved });`,
    ],
    [
      "a lock of the departure alone",
      `export const q = (tx) => tx.select().from(tripsWithDeleted).where(undefined).for("no key update");`,
    ],
    ["a shared read lock", `export const q = (tx) => tx.select().from(bookings).for("share");`],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it("lets the door itself lock seats, and tests", () => {
    const body = `export const q = (tx) => tx.select().from(bookings).for("update");`;
    expect(lint(body, "src/db/bookings/seat-locks.ts")).toEqual([]);
    expect(lint(body, "src/db/boarding/new-writer.test.ts")).toEqual([]);
  });
});
