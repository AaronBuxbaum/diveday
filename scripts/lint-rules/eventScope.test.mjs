import { describe, expect, it } from "vitest";

import { lintFixtures, refusals } from "./lint-fixtures.mjs";

const FILE = "src/db/demo/new-sweep.ts";
const IMPORTS = `import { bookings, executedDives, rollCallEventsBothSubjects, shops, tripStageEvents } from "@/db/schema";\n`;
const lint = (body, file = FILE) => refusals({ [file]: `${IMPORTS}${body}\n` }, "eventScope");

describe("eventScope", () => {
  it("refuses a read by trip alone, the rehearsals.ts shape", () => {
    expect(
      lint(`export const q = (db, tripIds) =>
  db
    .selectDistinct({ tripId: rollCallEventsBothSubjects.tripId })
    .from(rollCallEventsBothSubjects)
    .where(inArray(rollCallEventsBothSubjects.tripId, tripIds));`),
    ).toEqual([`${FILE}:5`]);
  });

  it("is never covered by its neighbour's shop filter", () => {
    expect(
      lint(`export async function f(db, shopId, tripId) {
  const a = await db.select().from(executedDives).where(eq(executedDives.tripId, tripId));
  const b = await db.select().from(tripStageEvents).where(eq(tripStageEvents.shopId, shopId));
  const c = await db.select().from(executedDives).where(eq(executedDives.shopId, shopId));
  return [a, b, c];
}`),
    ).toEqual([`${FILE}:3`]);
  });

  it("refuses a shop that is only projected, joined or grouped, never filtered", () => {
    expect(
      lint(`export const q = (db) =>
  db
    .select({ shopId: tripStageEvents.shopId, at: min(tripStageEvents.occurredAt) })
    .from(tripStageEvents)
    .innerJoin(shops, eq(shops.id, tripStageEvents.shopId))
    .groupBy(tripStageEvents.shopId);`),
    ).toEqual([`${FILE}:5`]);
  });

  it.each([
    [
      "a join with no shop in it",
      "export const q = (db) => db.select().from(bookings).innerJoin(tripStageEvents, eq(tripStageEvents.tripId, bookings.tripId));",
    ],
    [
      "a read in a callback beside a filter it does not run under",
      "export const pair = (db, shopId) => [eq(tripStageEvents.shopId, shopId), () => db.select().from(tripStageEvents)];",
    ],
    ["a copy in a variable", "export const trail = tripStageEvents;"],
  ])("refuses %s", (_name, body) => {
    expect(lint(body)).toEqual([`${FILE}:2`]);
  });

  it("refuses a renamed import", () => {
    expect(
      refusals(
        {
          [FILE]:
            'import { tripStageEvents as trail } from "@/db/schema";\nexport const t = trail;\n',
        },
        "eventScope",
      ),
    ).toEqual([`${FILE}:1`]);
  });

  it("names the fix in its message", () => {
    const { diagnostics } = lintFixtures({
      [FILE]: `${IMPORTS}export const q = (db) => db.select().from(tripStageEvents);\n`,
    });
    const [refusal] = diagnostics.filter((diagnostic) => diagnostic.rule === "eventScope");
    expect(refusal?.message).toMatch(/eq\(<table>\.shopId, shopId\)/);
  });

  it.each([
    [
      "a read that names the shop",
      "export const q = (db, shopId, tripId) => db.select().from(rollCallEventsBothSubjects).where(and(eq(rollCallEventsBothSubjects.shopId, shopId), eq(rollCallEventsBothSubjects.tripId, tripId)));",
    ],
    [
      "a filter over a set of shops",
      "export const q = (db, shopIds) => db.select().from(executedDives).where(inArray(executedDives.shopId, shopIds));",
    ],
    [
      "a join on the shop",
      "export const q = (db) => db.select().from(bookings).innerJoin(tripStageEvents, and(eq(tripStageEvents.shopId, bookings.shopId), eq(tripStageEvents.tripId, bookings.tripId)));",
    ],
    [
      "a read in an if test",
      "export async function f(db, shopId) {\n  if ((await db.select().from(tripStageEvents).where(eq(tripStageEvents.shopId, shopId))).length > 0) return 1;\n}",
    ],
    [
      "a read across shops that says why",
      "export const q = (db) =>\n  db\n    .select()\n    // biome-ignore lint/plugin/eventScope: the nightly sweep reads every shop\n    .from(tripStageEvents);",
    ],
    [
      "a table that is not an event table",
      "export const q = (db, tripId) => db.select().from(bookings).where(eq(bookings.tripId, tripId));",
    ],
  ])("leaves %s alone", (_name, body) => {
    expect(lint(body)).toEqual([]);
  });

  it.each(["src/features/records/retention/store.ts", "src/db/seed/x.ts", "src/db/x.test.ts"])(
    "leaves %s alone",
    (file) => {
      expect(lint("export const q = (db) => db.select().from(tripStageEvents);", file)).toEqual([]);
    },
  );

  it("refuses a read beside a scoped neighbour in one Promise.all", () => {
    const body = `export const q = (db, shopId, tripId) =>\n  Promise.all([\n    db.select().from(seatMarks).where(eq(seatMarks.tripId, tripId)),\n    db.select().from(seatMarks).where(and(eq(seatMarks.shopId, shopId), eq(seatMarks.tripId, tripId))),\n  ]);`;
    expect(lint(body)).toHaveLength(1);
  });

  it("leaves the founder's read of every real shop alone, and refuses one in that file by booking only", () => {
    const file = "src/features/reports/founder-metrics.ts";
    const read = (where) =>
      `export const q = (db, id) => db.select().from(seatMarks).where(${where});`;
    expect(lint(read('and(realShop(), eq(seatMarks.status, "boarded"))'), file)).toEqual([]);
    expect(lint(read("eq(seatMarks.bookingId, id)"), file)).toHaveLength(1);
  });
});
