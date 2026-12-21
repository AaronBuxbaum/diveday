import type { AppDb } from "@/db/client";

export const SENTINEL_DB: AppDb = { fake: "db" } as never;

export const EMPTY_DB: AppDb = {} as never;
