import { getTableName, is, Table } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";

function tableNameOf(value: unknown): string | null {
  return is(value, Table) ? getTableName(value) : null;
}

const schemaExports = new Map<string, unknown>(Object.entries(schema));

/** The database name of the schema export called `identifier`, or null. */
export function schemaTableNameOf(identifier: string): string | null {
  return tableNameOf(schemaExports.get(identifier));
}

/** Every table in the schema, by its database name. */
export function schemaTableNames(): string[] {
  return Object.values(schema)
    .map(tableNameOf)
    .filter((name): name is string => name !== null);
}

/** The schema's table export called `identifier`, or null. */
export function schemaTableOf(identifier: string): PgTable | null {
  const value = schemaExports.get(identifier);
  return is(value, PgTable) ? value : null;
}

/** Every table in the schema, by its database name. */
export function schemaTablesByName(): Map<string, PgTable> {
  return new Map(
    Object.values(schema).flatMap((value) =>
      is(value, PgTable) ? [[getTableName(value), value] as const] : [],
    ),
  );
}
