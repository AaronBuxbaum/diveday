import { PGlite } from "@electric-sql/pglite";
import { is } from "drizzle-orm";
import { PgAsyncDatabase } from "drizzle-orm/pg-core";
import type { AppDb } from "@/db/client";
import { instance } from "./narrow";

function isAppDb(value: unknown): value is AppDb {
  return is(value, PgAsyncDatabase);
}

export function appDb(handle: unknown): AppDb {
  if (isAppDb(handle)) return handle;
  throw new Error("expected a drizzle Postgres database or transaction");
}

export function pgliteOf(db: AppDb): PGlite {
  return instance(db.$client, PGlite);
}
