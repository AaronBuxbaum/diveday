import type { PgTable } from "drizzle-orm/pg-core";

type RetentionFate = "window" | { unbounded: string } | { outside: string };
type ExportFate = "file" | { foldedInto: string } | { excluded: string };
type ErasureFate = "swept" | { kept: string; outside?: never } | { outside: string; kept?: never };

type Moved = { merge: "move"; singleton?: true };
type Refused = { merge: "refuse"; withoutShop?: true };
type LeftBehind = { merge: "leave"; why: string };
type DroppedOnMerge = { merge: "delete"; why: string };

type Kept = { erase: "keep"; eraseWhy?: string };
type Swept<Column> = { erase: "delete" | "scrub" | "null"; eraseIn: string; eraseBy?: Column };

type Own = { export: "own" };
type Withheld = { export: "withheld"; exportWhy: string };

type SubjectFate<Column> = { kind: "subject" } & (Moved | LeftBehind | DroppedOnMerge) &
  (Required<Kept> | Swept<Column> | { erase: "delete" }) &
  (Own | Withheld);
type CrewFate<Column> = { kind: "crew" } & (Refused | LeftBehind) &
  (Kept | Swept<Column>) &
  (Own | Withheld);
type LoginFate<Column> = { kind: "login" } & (Refused | LeftBehind) & (Kept | Swept<Column>);
type ActorFate<Column> = { kind: "actor"; export?: "withheld"; exportWhy?: string } & LeftBehind &
  (Partial<Kept> | Swept<Column>);

type PersonFate<Column> =
  | SubjectFate<Column>
  | CrewFate<Column>
  | LoginFate<Column>
  | ActorFate<Column>;

type PersonColumnKey<Columns extends PgTable["_"]["columns"]> = {
  [C in keyof Columns & string]: C extends "personId" | `${string}PersonId`
    ? C
    : C extends `${string}By`
      ? Columns[C]["_"]["dataType"] extends "string uuid"
        ? C
        : never
      : never;
}[keyof Columns & string];

type PeopleFacts<Columns extends PgTable["_"]["columns"]> = [PersonColumnKey<Columns>] extends [
  never,
]
  ? { people?: never }
  : { people: Record<PersonColumnKey<Columns>, PersonFate<keyof Columns & string>> };

type CsvName = `${string}.csv`;

type ExportFacts<Column extends string> =
  | {
      export: "file";
      exportFiles?: readonly [CsvName, ...CsvName[]];
      exportWithout?: { [C in Exclude<Column, "shopId">]?: string };
    }
  | { export: Exclude<ExportFate, "file">; exportFiles?: never; exportWithout?: never };

export type TableFacts = {
  retention: RetentionFate;
  export: ExportFate;
  exportFiles?: readonly CsvName[];
  exportWithout?: Record<string, string>;
  erasure: ErasureFate;
};

type TableKey<Schema> = {
  [K in keyof Schema]: Schema[K] extends PgTable ? K : never;
}[keyof Schema];

type TableAt<Schema, K extends keyof Schema> = Schema[K] extends PgTable ? Schema[K] : never;

export type TableFactsOf<Schema> = {
  [K in TableKey<Schema>]: Pick<TableFacts, "retention" | "erasure"> &
    ExportFacts<keyof TableAt<Schema, K>["_"]["columns"] & string> &
    PeopleFacts<TableAt<Schema, K>["_"]["columns"]>;
};

export type TablesKept<
  Schema,
  Facts extends Record<TableKey<Schema>, TableFacts>,
  Fate extends RetentionFate,
> = {
  [K in TableKey<Schema>]: Facts[K]["retention"] extends Fate
    ? TableAt<Schema, K>["_"]["name"]
    : never;
}[TableKey<Schema>];

type PersonRowsAt<Name extends string, People> = {
  [C in keyof People]: { table: Name; column: string } & People[C];
}[keyof People];

export type PersonRowsOf<Schema, Facts> = {
  [K in TableKey<Schema> & keyof Facts]: Facts[K] extends { people: infer People }
    ? PersonRowsAt<TableAt<Schema, K>["_"]["name"], People>
    : never;
}[TableKey<Schema> & keyof Facts];
