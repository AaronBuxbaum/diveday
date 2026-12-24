import { sql } from "drizzle-orm";
import { expect } from "vitest";
import type { DbExecutor } from "@/db/client";

/**
 * Run `write` with every insert and update on `table` failing as that unique index's violation
 * would, so a test can ask what a writer answers for each index by name. Needs a database of its
 * own (`seededShopContext`), not the file's shared one.
 */
export async function whileViolating<T>(
  db: DbExecutor,
  table: string,
  indexName: string,
  write: () => Promise<T>,
): Promise<T> {
  await db.execute(
    sql.raw(`create or replace function test_unique_violation() returns trigger language plpgsql as
      $$ begin raise exception 'forced unique violation' using errcode = '23505', constraint = tg_argv[0]; end $$`),
  );
  await db.execute(
    sql.raw(`create trigger test_unique_violation before insert or update on "${table}"
      for each row execute function test_unique_violation('${indexName}')`),
  );
  try {
    return await write();
  } finally {
    await db.execute(sql.raw(`drop trigger test_unique_violation on "${table}"`));
  }
}

/** What a test expects when that violation reaches its caller unanswered. */
export const thrownViolation = (indexName: string) => ({
  cause: expect.objectContaining({ code: "23505", constraint: indexName }),
});
