import { drizzle } from "drizzle-orm/pglite";
import type { AppDb } from "@/db/client";
import { appDb } from "./app-db";

const NO_ROWS = { from: () => NO_ROWS, where: () => NO_ROWS, limit: async () => [] };

export const FAKE_DB: AppDb = appDb(
  Object.assign(drizzle.mock(), {
    select: () => NO_ROWS,
    transaction: <T>(run: (tx: unknown) => Promise<T>): Promise<T> => run(FAKE_DB),
  }),
);
