import { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { appDb } from "./app-db";

function refuse(): never {
  throw new Error("the code under test queried a stand-in with no database behind it");
}

const unqueryable = Object.assign(Object.create(PgAsyncDatabase.prototype), {
  select: refuse,
  selectDistinct: refuse,
  selectDistinctOn: refuse,
  insert: refuse,
  update: refuse,
  delete: refuse,
  execute: refuse,
  transaction: refuse,
  with: refuse,
  $with: refuse,
  $count: refuse,
});

export const SENTINEL_DB: AppDb = appDb(Object.assign(Object.create(unqueryable), { fake: "db" }));

export const EMPTY_DB: AppDb = appDb(Object.create(unqueryable));

/** {@link EMPTY_DB} for code that opens a transaction: whatever it calls is a mock, and still may not query. */
export const TRANSACTING_DB: AppDb = appDb(
  Object.assign(Object.create(EMPTY_DB), {
    transaction: <T>(act: (tx: AppDb) => Promise<T>) => act(EMPTY_DB),
  }),
);
