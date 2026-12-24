import { getColumns } from "drizzle-orm";
import { type PgColumn, PgCustomColumn, type PgTable } from "drizzle-orm/pg-core";
import { schemaTablesByName } from "./schema-tables";

/** Every `jsonOf` column in the schema, with the table that holds it. */
export function shapedJsonColumns(): { table: PgTable; column: PgColumn }[] {
  return [...schemaTablesByName().values()].flatMap((table) =>
    Object.values(getColumns(table)).flatMap((column) =>
      column instanceof PgCustomColumn && column.getSQLType() === "jsonb"
        ? [{ table, column }]
        : [],
    ),
  );
}

/** Reads are not parsed in production; a test database refuses a stored value its column's shape refuses. */
export function checkJsonReads(): void {
  for (const { column } of shapedJsonColumns()) {
    column.mapFromDriverValue = (value: unknown) => column.mapToDriverValue(value);
  }
}
