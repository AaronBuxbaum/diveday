import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const FILE = "src/features/boarding/new-read.ts";
const IMPORTS = `import { seatMarks } from "@/db/schema";\nimport { markWithNewer } from "@/db/boarding/roll-call-order";\n`;
const lint = (body) => refusals({ [FILE]: `${IMPORTS}${body}\n` }, "eventScope");

describe("eventScope follows markWithNewer's pair", () => {
  it("refuses a read of the mark by trip alone", () => {
    expect(
      lint(`const dockMarks = markWithNewer(seatMarks, "dock");
export const q = (db, tripId) =>
  db.select().from(dockMarks.mark).where(eq(dockMarks.mark.tripId, tripId));`),
    ).toEqual([`${FILE}:5`]);
  });

  it("refuses a read of the newer twin by trip alone", () => {
    expect(
      lint(`const dockMarks = markWithNewer(seatMarks, "dock");
export const q = (db, tripId) =>
  db.select().from(dockMarks.newer).where(eq(dockMarks.newer.tripId, tripId));`),
    ).toEqual([`${FILE}:5`]);
  });

  it("refuses the pair read straight off the call", () => {
    expect(
      lint(`export const q = (db, tripId) =>
  db.select().from(markWithNewer(seatMarks, "dock").mark).where(eq(seatMarks.tripId, tripId));`),
    ).toEqual([`${FILE}:4`]);
  });

  it.each([
    ["destructured", 'const { mark: dock, newer } = markWithNewer(seatMarks, "dock");'],
    ["named otherwise", 'const dock = markWithNewer(seatMarks, "dock");'],
  ])("refuses the pair %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:3`]);
  });

  it("refuses a copy of one half", () => {
    expect(
      lint(`const dockMarks = markWithNewer(seatMarks, "dock");
const dock = dockMarks.mark;`),
    ).toEqual([`${FILE}:4`]);
  });

  it("leaves a read that names the shop alone", () => {
    expect(
      lint(`const dockMarks = markWithNewer(seatMarks, "dock");
export const q = (db, shopId) =>
  db
    .select()
    .from(dockMarks.mark)
    .where(and(eq(dockMarks.mark.shopId, shopId), notExists(
      db.select().from(dockMarks.newer).where(eq(dockMarks.newer.shopId, dockMarks.mark.shopId)),
    )));`),
    ).toEqual([]);
  });
});
