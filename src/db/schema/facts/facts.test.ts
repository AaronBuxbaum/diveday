import { getColumns, getTableName } from "drizzle-orm";
import { getTableConfig, type PgTable, pgTable, uuid } from "drizzle-orm/pg-core";
import { describe, expect, expectTypeOf, it } from "vitest";
import { peopleWithRemoved } from "@/db/schema/core";
import { entriesOf } from "@/lib/platform/typed-record";
import { schemaTableOf, schemaTablesByName } from "@/test/schema-tables";
import { TABLE_FACTS } from ".";
import type { TableFactsOf } from "./table-facts";

function personColumnsOf(table: PgTable): string[] {
  const referencing = new Set(
    getTableConfig(table).foreignKeys.flatMap((key) => {
      const { columns, foreignTable, foreignColumns } = key.reference();
      return foreignTable === peopleWithRemoved
        ? columns.flatMap(({ name }, at) => (foreignColumns[at]?.name === "id" ? [name] : []))
        : [];
    }),
  );
  return Object.entries(getColumns(table))
    .filter(([, column]) => referencing.has(column.name) || column.name.endsWith("person_id"))
    .map(([key]) => key);
}

describe("table facts", () => {
  it("answer retention, export and erasure for exactly the schema's tables", () => {
    const answered = Object.entries(TABLE_FACTS).map(([key, facts]) => {
      const table = schemaTableOf(key);
      expect(facts.retention, `${key} retention`).toBeTruthy();
      expect(facts.export, `${key} export`).toBeTruthy();
      expect(facts.erasure, `${key} erasure`).toBeTruthy();
      if (typeof facts.retention === "object" && "unbounded" in facts.retention)
        expect(facts.retention.unbounded.length, `${key} says why it is kept`).toBeGreaterThan(40);
      return table ? getTableName(table) : key;
    });
    expect(answered.toSorted()).toEqual([...schemaTablesByName().keys()].toSorted());
  });

  it("give every person column of a table a fate, and no other column", () => {
    for (const [key, facts] of entriesOf(TABLE_FACTS)) {
      const table = schemaTableOf(key);
      if (!table) throw new Error(`${key} is not a table`);
      const stated = "people" in facts ? Object.keys(facts.people) : [];
      expect([key, stated.toSorted()]).toEqual([key, personColumnsOf(table).toSorted()]);
    }
  });

  it("do not compile for a person column with no fate, or a fate that says too little", () => {
    const moods = pgTable("moods", {
      id: uuid("id").primaryKey(),
      shopId: uuid("shop_id"),
      personId: uuid("person_id"),
      notedByPersonId: uuid("noted_by_person_id"),
      checkedBy: uuid("checked_by"),
    });
    type Stated = TableFactsOf<{ moods: typeof moods }>["moods"];
    type People = Stated["people"];
    type Subject = People["personId"];
    type Actor = People["notedByPersonId"];

    expectTypeOf<keyof People>().toEqualTypeOf<"personId" | "notedByPersonId" | "checkedBy">();
    expectTypeOf<Omit<People, "notedByPersonId">>().not.toExtend<People>();
    expectTypeOf<Omit<Stated, "people">>().not.toExtend<Stated>();
    expectTypeOf<Omit<Stated, "erasure">>().not.toExtend<Stated>();
    expectTypeOf<{ kept: string }>().toExtend<Stated["erasure"]>();
    expectTypeOf<{ kept: string; outside: string }>().not.toExtend<Stated["erasure"]>();
    expectTypeOf<
      keyof NonNullable<Extract<Stated, { export: "file" }>["exportWithout"]>
    >().toEqualTypeOf<"id" | "personId" | "notedByPersonId" | "checkedBy">();
    expectTypeOf<{ kind: "actor"; merge: "leave"; why: string }>().toExtend<Actor>();
    expectTypeOf<{ kind: "actor"; merge: "leave" }>().not.toExtend<Actor>();
    expectTypeOf<{ kind: "actor"; merge: "move" }>().not.toExtend<Actor>();
    expectTypeOf<{
      kind: "subject";
      merge: "move";
      erase: "delete";
      export: "own";
    }>().toExtend<Subject>();
    expectTypeOf<{ kind: "subject"; merge: "move"; erase: "delete" }>().not.toExtend<Subject>();
    expectTypeOf<{ kind: "subject"; merge: "move"; export: "own" }>().not.toExtend<Subject>();
    expect(personColumnsOf(moods)).toEqual(["personId", "notedByPersonId"]);
  });
});
