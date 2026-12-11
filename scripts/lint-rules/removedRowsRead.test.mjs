import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const TABLES = ["peopleWithRemoved", "tripsWithDeleted"];
const FILE = "src/features/x/new-read.ts";

const withImport = (table, body) =>
  `import { alias } from "drizzle-orm/pg-core";\nimport { bookings, ${table} } from "@/db/schema";\n${body}\n`;

describe("removedRowsRead", () => {
  it.each(TABLES)("refuses a new reader of %s in every layer", (table) => {
    const files = [
      "src/db/money/new-scan.ts",
      "src/features/reports/new-digest.ts",
      "src/app/s/[shopSlug]/page.tsx",
      "src/lib/records/new.ts",
      "src/components/New.tsx",
    ];
    const read = withImport(table, `export const read = (db) => db.select().from(${table});`);
    const seen = refusals(Object.fromEntries(files.map((file) => [file, read])), "removedRowsRead");
    expect([...new Set(seen.map((line) => line.split(":")[0]))].sort()).toEqual([...files].sort());
  });

  it.each(
    TABLES.flatMap((table) => [
      [
        table,
        "an inner join",
        `export const q = (db) => db.select().from(bookings).innerJoin(${table}, undefined);`,
      ],
      [
        table,
        "a left join",
        `export const q = (db) => db.select().from(bookings).leftJoin(\n  ${table},\n  undefined,\n);`,
      ],
      [table, "an alias", `export const other = alias(${table}, "other");`],
      [
        table,
        "a locked read",
        `export const q = (tx) => tx.select().from(${table}).for("update");`,
      ],
    ]),
  )("refuses %s read through %s", (table, _shape, body) => {
    expect(refusals({ [FILE]: withImport(table, body) }, "removedRowsRead")).toEqual([`${FILE}:3`]);
  });

  it.each(TABLES)("leaves writes to %s alone", (table) => {
    const body = [
      `export const a = (db) => db.insert(${table}).values({});`,
      `export const b = (db) => db.update(${table}).set({}).where(undefined);`,
      `export const c = (db) => db.delete(${table}).where(undefined);`,
    ].join("\n");
    expect(refusals({ [FILE]: withImport(table, body) }, "removedRowsRead")).toEqual([]);
  });

  it("leaves the live views, tests and the frozen readers alone", () => {
    expect(
      refusals(
        {
          [FILE]:
            'import { people, trips } from "@/db/schema";\nexport const q = (db) => db.select().from(people).innerJoin(trips, undefined);\n',
          "src/features/x/new-read.test.ts": withImport(
            "peopleWithRemoved",
            "export const q = (db) => db.select().from(peopleWithRemoved);",
          ),
          "src/db/export/index.ts": withImport(
            "peopleWithRemoved",
            "export const q = (db) => db.select().from(peopleWithRemoved);",
          ),
        },
        "removedRowsRead",
      ),
    ).toEqual([]);
  });
});
