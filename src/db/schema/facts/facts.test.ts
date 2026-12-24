import { getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { schemaTableOf, schemaTablesByName } from "@/test/schema-tables";
import { TABLE_FACTS } from ".";

describe("table facts", () => {
  it("answer retention and export for exactly the schema's tables", () => {
    const answered = Object.entries(TABLE_FACTS).map(([key, facts]) => {
      const table = schemaTableOf(key);
      expect(facts.retention, `${key} retention`).toBeTruthy();
      expect(facts.export, `${key} export`).toBeTruthy();
      return table ? getTableName(table) : key;
    });
    expect(answered.toSorted()).toEqual([...schemaTablesByName().keys()].toSorted());
  });
});
