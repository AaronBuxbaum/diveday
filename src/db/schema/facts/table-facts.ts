import type { PgTable } from "drizzle-orm/pg-core";

type RetentionFate = "window" | "unbounded" | { outside: string };
type ExportFate = "file" | { foldedInto: string } | { excluded: string };
export type TableFacts = { retention: RetentionFate; export: ExportFate };

type TableKey<Schema> = {
  [K in keyof Schema]: Schema[K] extends PgTable ? K : never;
}[keyof Schema];

export type TableFactsOf<Schema> = Record<TableKey<Schema>, TableFacts>;

export type TablesKept<
  Schema,
  Facts extends TableFactsOf<Schema>,
  Fate extends TableFacts["retention"],
> = {
  [K in TableKey<Schema>]: Facts[K]["retention"] extends Fate
    ? Schema[K] extends PgTable
      ? Schema[K]["_"]["name"]
      : never
    : never;
}[TableKey<Schema>];
