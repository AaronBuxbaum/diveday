import { getColumns, getTableName, is, Table } from "drizzle-orm";
import { PgTable } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import { TABLE_FACTS } from "@/db/schema/facts";
import type { TableFacts } from "@/db/schema/facts/table-facts";
import { entriesOf } from "@/lib/platform/typed-record";

function tableNameOf(value: unknown): string | null {
  return is(value, Table) ? getTableName(value) : null;
}

const schemaExports = new Map<string, unknown>(Object.entries(schema));

/** The database name of the schema export called `identifier`, or null. */
export function schemaTableNameOf(identifier: string): string | null {
  return tableNameOf(schemaExports.get(identifier));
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

export function tablesByErasure(fate: "swept" | "kept" | "outside"): Set<string> {
  return new Set(
    schemaTablesWhere(({ erasure }) =>
      typeof erasure === "string" ? erasure === fate : fate in erasure,
    ).keys(),
  );
}

export function exportFilesByTable(): Map<string, readonly string[]> {
  return new Map(
    entriesOf(TABLE_FACTS).flatMap(([identifier, facts]) => {
      const name = facts.export === "file" ? schemaTableNameOf(identifier) : null;
      if (!name) return [];
      return [[name, "exportFiles" in facts ? facts.exportFiles : [`${name}.csv`]] as const];
    }),
  );
}

export function columnsLeftOutOfExport(): Map<string, Set<string>> {
  return new Map(
    entriesOf(TABLE_FACTS).flatMap(([identifier, facts]) => {
      const table = schemaTableOf(identifier);
      if (!table || !("exportWithout" in facts)) return [];
      const left = Object.entries(getColumns(table)).filter(([key]) => key in facts.exportWithout);
      return [[getTableName(table), new Set(left.map(([, column]) => column.name))] as const];
    }),
  );
}

export function schemaTablesWhere(matches: (facts: TableFacts) => boolean): Map<string, PgTable> {
  return new Map(
    entriesOf(TABLE_FACTS).flatMap(([identifier, facts]) => {
      const table = matches(facts) ? schemaTableOf(identifier) : null;
      return table ? [[getTableName(table), table] as const] : [];
    }),
  );
}
