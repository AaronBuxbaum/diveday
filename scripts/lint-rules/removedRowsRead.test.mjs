import { describe, expect, it } from "vitest";

import { refusals } from "./lint-fixtures.mjs";

const TABLES = [
  ["peopleWithRemoved", "includingRemoved"],
  ["tripsWithDeleted", "includingDeleted"],
];
const FILE = "src/features/x/new-read.ts";
const MANIFESTS = "src/db/boarding/manifests/build.ts";

const withImport = (table, body, wrap = "") =>
  `import { alias } from "drizzle-orm/pg-core";\nimport { bookings, ${table}${wrap ? `, ${wrap}` : ""} } from "@/db/schema";\n${body}\n`;

const lint = (body, table, wrap, file = FILE) =>
  refusals({ [file]: withImport(table, body, wrap) }, "removedRowsRead");

describe("removedRowsRead", () => {
  it.each(TABLES)("refuses a new unfiltered reader of %s in every layer", (table) => {
    const files = [
      MANIFESTS,
      "src/db/money/new-scan.ts",
      "src/features/reports/new-digest.ts",
      "src/app/s/[shopSlug]/page.tsx",
      "src/lib/records/new.ts",
      "src/components/New.tsx",
      "src/test/new-fixture.ts",
    ];
    const read = withImport(table, `export const read = (db) => db.select().from(${table});`);
    const seen = refusals(Object.fromEntries(files.map((file) => [file, read])), "removedRowsRead");
    expect([...new Set(seen.map((line) => line.split(":")[0]))].sort()).toEqual([...files].sort());
  });

  it.each(
    TABLES.flatMap(([table]) => [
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
      [
        table,
        "a grouped read",
        `export const q = (db) => db.select({ id: ${table}.id }).from(${table}).groupBy(${table}.id);`,
      ],
      [
        table,
        "a table passed through some other function",
        `export const q = (db) => db.select().from(pick(${table}));`,
      ],
    ]),
  )("refuses %s read through %s with no filter", (table, _shape, body) => {
    expect(lint(body, table, "", MANIFESTS)).toEqual([`${MANIFESTS}:3`]);
  });

  it.each(TABLES)("refuses %s filtered only in a neighbouring query", (table) => {
    const body = [
      "export async function q(db) {",
      `  await db.select().from(${table}).where(isNull(${table}.deletedAt));`,
      `  return db.select().from(${table});`,
      "}",
    ].join("\n");
    expect(lint(body, table, "", MANIFESTS)).toEqual([`${MANIFESTS}:5`]);
  });

  it.each(TABLES)("refuses %s filtered on another table", (table) => {
    const other = table === "tripsWithDeleted" ? "peopleWithRemoved" : "tripsWithDeleted";
    const body = `export const q = (db) => db.select().from(${table}).where(isNull(${other}.deletedAt));`;
    expect(lint(body, table)).toEqual([`${FILE}:3`]);
  });

  it.each(TABLES)("accepts %s with the live filter in the same statement", (table) => {
    const body = [
      `export const a = (db) => db.select().from(${table}).where(isNull(${table}.deletedAt));`,
      `export const b = (db) => db.select().from(bookings).innerJoin(${table}, and(eq(${table}.id, bookings.id), isNull(${table}.deletedAt)));`,
      "export async function c(db) {",
      `  const rows = await db.select({ id: ${table}.id }).from(${table}).where(isNull(${table}.deletedAt)).groupBy(${table}.id);`,
      "  return rows;",
      "}",
      `export const d = (db) => db.transaction(async (tx) => tx.select().from(${table}).where(isNull(${table}.deletedAt)).for("update"));`,
    ].join("\n");
    expect(lint(body, table, "", MANIFESTS)).toEqual([]);
  });

  it("accepts the helpers that expand to the live filter", () => {
    const body = [
      "export const a = (db) => db.select().from(bookings).innerJoin(tripsWithDeleted, eq(tripsWithDeleted.id, bookings.tripId)).where(diveDay(tripsWithDeleted));",
      "export const b = (db) => db.select().from(tripsWithDeleted).where(livePublicTripForShop(tripsWithDeleted, shopId));",
      "export const c = (db) => db.select().from(bookings).innerJoin(tripsWithDeleted, undefined).where(numberedDiveDay(tripsWithDeleted));",
      "export const d = (db) => db.select().from(bookings).innerJoin(tripsWithDeleted, undefined).where(seatCanBeDiveDay(tripsWithDeleted));",
    ].join("\n");
    expect(lint(body, "tripsWithDeleted")).toEqual([]);
    expect(
      lint(
        "export const e = (db) => db.select().from(peopleWithRemoved).where(activeDiverWhere(shopId));",
        "peopleWithRemoved",
      ),
    ).toEqual([]);
  });

  it.each(TABLES)("accepts %s wrapped in %s", (table, wrap) => {
    const body = [
      `export const a = (db) => db.select().from(${wrap}(${table}));`,
      `export const b = (db) => db.select().from(bookings).leftJoin(${wrap}(${table}), undefined);`,
      `export const c = alias(${wrap}(${table}), "c");`,
      `export const d = (id) => sql\`select 1 from \${${wrap}(${table})} where id = \${id}\`;`,
    ].join("\n");
    expect(lint(body, table, wrap, MANIFESTS)).toEqual([]);
  });

  it.each(TABLES)("refuses a sql template that reads %s unfiltered", (table) => {
    const body = `export const q = (id) => sql\`exists (select 1 from \${${table}} where \${${table}.id} = \${id})\`;`;
    expect(lint(body, table, "", MANIFESTS)).toEqual([`${MANIFESTS}:3`]);
  });

  it.each(TABLES)("accepts a sql template on %s that filters, or writes", (table) => {
    const body = [
      `export const a = (id) => sql\`exists (select 1 from \${${table}} where \${${table}.id} = \${id} and \${${table}.deletedAt} is null)\`;`,
      `export const b = (id) => sql\`select 1 from \${${table}} as t where t.deleted_at is null\`;`,
      `export const c = (id) => sql\`update \${${table}} set created_at = now() where id = \${id}\`;`,
    ].join("\n");
    expect(lint(body, table)).toEqual([]);
  });

  it.each(TABLES)("refuses %s imported under another name or read off a namespace", (table) => {
    const contents = [
      `import { ${table} as rows } from "@/db/schema";`,
      'import * as schema from "@/db/schema";',
      "export const a = (db) => db.select().from(rows);",
      `export const b = (db) => db.select().from(schema.${table});`,
      "",
    ].join("\n");
    expect(refusals({ [MANIFESTS]: contents }, "removedRowsRead")).toEqual([
      `${MANIFESTS}:1`,
      `${MANIFESTS}:4`,
    ]);
  });

  it.each(TABLES)("leaves writes to %s alone", (table) => {
    const body = [
      `export const a = (db) => db.insert(${table}).values({});`,
      `export const b = (db) => db.update(${table}).set({}).where(undefined);`,
      `export const c = (db) => db.delete(${table}).where(undefined);`,
    ].join("\n");
    expect(lint(body, table)).toEqual([]);
  });

  it("leaves the live views and tests alone", () => {
    expect(
      refusals(
        {
          [FILE]:
            'import { people, trips } from "@/db/schema";\nexport const q = (db) => db.select().from(people).innerJoin(trips, undefined);\n',
          "src/features/x/new-read.test.ts": withImport(
            "peopleWithRemoved",
            "export const q = (db) => db.select().from(peopleWithRemoved);",
          ),
        },
        "removedRowsRead",
      ),
    ).toEqual([]);
  });

  it.each(
    TABLES.flatMap(([table]) => [
      [
        table,
        "a copy in a variable",
        `const t = ${table};\nexport const q = (db) => db.select().from(t);`,
      ],
      [
        table,
        "a pick by condition",
        `export const q = (db, all) => db.select().from(all ? ${table} : bookings);`,
      ],
      [
        table,
        "a name destructured from the schema",
        `import * as schema from "@/db/schema";\nconst { ${table}: t } = schema;\nexport const q = (db) => db.select().from(t);`,
      ],
      [
        table,
        "a sql template that only mentions the deleted column",
        `import { sql } from "drizzle-orm";\nexport const q = sql\`select 1 from \${${table}} where deleted_at is not null\`;`,
      ],
      [table, "a fallback pick", `export const q = (db, t) => db.select().from(t ?? ${table});`],
      [
        table,
        "a later assignment",
        `let t = bookings;\nt = ${table};\nexport const q = (db) => db.select().from(t);`,
      ],
      [
        table,
        "a filter that sits inside or()",
        `import { isNull, or } from "drizzle-orm";\nexport const q = (db) => db.select().from(${table}).where(or(isNull(${table}.deletedAt), undefined));`,
      ],
    ]),
  )("refuses %s read through %s", (table, _name, body) => {
    expect(lint(body, table)).not.toEqual([]);
  });
});
