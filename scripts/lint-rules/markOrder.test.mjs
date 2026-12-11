import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/boarding/new-reader.ts";
const IMPORTS = `import * as schema from "@/db/schema";\nimport { crewMarks, rollCallEventsBothSubjects, seatMarks } from "@/db/schema";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "markOrder");

describe("markOrder", () => {
  it("refuses the hand-written order that once forgot seq", () => {
    expect(
      lint(
        "export const q = (db) => db.select().from(seatMarks).orderBy(desc(seatMarks.occurredAt), desc(seatMarks.createdAt));",
      ),
    ).toEqual([`${FILE}:3`, `${FILE}:3`]);
  });

  it.each([
    ["an ascending crew order", "export const o = asc(crewMarks.seq);"],
    [
      "a bare orderBy column",
      "export const q = (db) => db.select().from(seatMarks).orderBy(seatMarks.occurredAt);",
    ],
    ["a seq comparison", "export const c = (older) => gt(seatMarks.seq, older.seq);"],
    ["a seq on the right", "export const c = (newer) => lt(newer.seq, crewMarks.seq);"],
    [
      "an anti-join that leaves seq out",
      "export const c = (newer) => gt(seatMarks.occurredAt, newer.createdAt);",
    ],
    [
      "a raw descending sql order",
      "export const s = sql`order by ${rollCallEventsBothSubjects.createdAt} DESC`;",
    ],
    ["a raw seq in sql", "export const s = sql`${seatMarks.seq} > 4`;"],
    ["an order read off a namespace", "export const o = desc(schema.seatMarks.seq);"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:3`]);
  });

  it.each([
    ["an alias of a view", 'export const newer = alias(seatMarks, "newer");'],
    [
      "an alias of the table under both",
      'export const older = alias(rollCallEventsBothSubjects, "older");',
    ],
    ["a copy in a variable", "export const marks = seatMarks;"],
    ["a copy off a namespace", "export const marks = schema.crewMarks;"],
  ])("refuses %s, the door an order could slip through", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:3`]);
  });

  it("refuses a renamed import", () => {
    expect(
      refusals(
        { [FILE]: 'import { seatMarks as marks } from "@/db/schema";\nexport const o = marks;\n' },
        "markOrder",
      ),
    ).toEqual([`${FILE}:1`]);
  });

  it("names the helpers in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const o = asc(crewMarks.seq);\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "markOrder");
    expect(refusal?.message).toMatch(/newestMarkFirst.*isNewerMark.*compareMarkOrder/s);
  });

  it.each([
    [
      "the helpers",
      "export const q = (db) => db.select().from(seatMarks).orderBy(...newestMarkFirst(seatMarks));",
    ],
    ["the alias door", 'export const pair = markWithNewer(crewMarks, "sailed");'],
    [
      "a projection of seq for an in-memory sort",
      "export const q = (db) => db.select({ seq: seatMarks.seq }).from(seatMarks);",
    ],
    [
      "a date window on occurredAt",
      "export const w = (from, to) => and(gte(seatMarks.occurredAt, from), lt(seatMarks.occurredAt, to));",
    ],
    ["the words in a comment", "// desc(seatMarks.seq) in a comment\nexport const x = 1;"],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each([
    "src/db/boarding/roll-call-order.ts",
    "src/db/schema/dive-day.ts",
    "src/db/boarding/roll-call-subject.test.ts",
  ])("leaves %s alone", (file) => {
    expect(
      lint('export const o = asc(crewMarks.seq);\nexport const n = alias(seatMarks, "n");', file),
    ).toEqual([]);
  });

  it.each([
    ["a newer-than comparison between the two copies", "gt(newerDock.occurredAt, dock.occurredAt)"],
    ["an order on a copy", "desc(dock.occurredAt)"],
    ["a comparison with the copy on the left", "gt(newerDock.occurredAt, crewMarks.occurredAt)"],
    ["a seq comparison between the two copies", "gt(newerDock.seq, dock.seq)"],
    ["the newer-than helper with its arguments swapped", "isNewerMark(dock, newerDock)"],
    ["a bare order on a copy", "(db) => db.select().from(dock).orderBy(dock.occurredAt)"],
    ["a raw order on a copy", "sql`${dock.occurredAt} desc`"],
    ["a raw seq comparison", "sql`${newerDock.seq} > ${dock.seq}`"],
  ])("refuses %s handed back by markWithNewer", (_name, expression) => {
    const body = `import { markWithNewer } from "@/db/boarding/roll-call-order";\nconst { mark: dock, newer: newerDock } = markWithNewer(seatMarks, "dock");\nexport const c = ${expression};`;
    expect(lint(body)).not.toEqual([]);
  });

  it("leaves the pair's own newer-than and the order helpers alone", () => {
    const body = `import { markWithNewer, newestMarkFirst } from "@/db/boarding/roll-call-order";\nconst { mark: dock, newer: newerDock, newerIsLater } = markWithNewer(seatMarks, "dock");\nexport const c = (db) => db.select({ at: dock.occurredAt }).from(newerDock).where(newerIsLater).orderBy(...newestMarkFirst(dock));`;
    expect(lint(body)).toEqual([]);
  });
});
