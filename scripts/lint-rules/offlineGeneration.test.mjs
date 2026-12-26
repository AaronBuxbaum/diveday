import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/boarding/no-show.ts";
const lint = (set, file = FILE) =>
  refusals(
    {
      [file]: `import { bookings } from "@/db/schema";\nexport const f = (tx, next) => tx.update(bookings).set(${set});\n`,
    },
    "offlineGeneration",
  );
const SEAT = "{ offlineAssignmentGeneration: next }";

describe("offlineGeneration", () => {
  it.each([
    ["a seat's number", SEAT],
    ["a meeting's number", "{ offlineMeetingGeneration: next }"],
    ["a number beside other columns", '{ status: "booked", offlineAssignmentGeneration: next }'],
  ])("refuses %s set by hand", (_name, set) => {
    expect(lint(set)).toEqual([`${FILE}:2`]);
  });

  it.each([
    ["held in a variable first", "tx.update(bookings).set(values)"],
    ["spread into the write", 'tx.update(bookings).set({ status: "booked", ...values })'],
  ])("refuses a number %s", (_name, write) => {
    const body = `export const f = (tx, next) => {\n  const values = ${SEAT};\n  return ${write};\n};\n`;
    expect(refusals({ [FILE]: body }, "offlineGeneration")).toEqual([`${FILE}:3`]);
  });

  it.each(["const values: Patch", "let values"])("refuses a number held in %s", (held) => {
    const body = `export const f = (tx, next) => {\n  ${held} = ${SEAT};\n  return tx.update(bookings).set(values);\n};\n`;
    expect(refusals({ [FILE]: body }, "offlineGeneration")).toEqual([`${FILE}:3`]);
  });

  it("leaves a value read off a row that also holds a number alone", () => {
    const body = `export const f = (tx, next) => {\n  const row = pick(${SEAT});\n  return tx.update(bookings).set({ status: row.status });\n};\n`;
    expect(refusals({ [FILE]: body }, "offlineGeneration")).toEqual([]);
  });

  it("refuses a number in shorthand", () => {
    expect(lint("{ offlineAssignmentGeneration }")).toEqual([`${FILE}:2`]);
  });

  it("leaves a variable that holds other columns alone", () => {
    const body = `export const f = (tx, next) => {\n  const seen = ${SEAT};\n  const values = { status: "booked" };\n  show(seen);\n  return tx.update(bookings).set(values);\n};\n`;
    expect(refusals({ [FILE]: body }, "offlineGeneration")).toEqual([]);
  });

  it("leaves other columns alone", () => {
    expect(lint('{ status: "booked" }')).toEqual([]);
  });

  it.each(["src/db/boarding/offline-generation.ts", "src/features/boarding/no-show.test.ts"])(
    "leaves %s alone",
    (file) => {
      expect(lint(SEAT, file)).toEqual([]);
    },
  );
});
