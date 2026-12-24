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

/**
 * `db`, with `arrive` run just before the first transaction opened `depth` levels down: where a
 * racing writer lands between a writer's read and its insert.
 */
export function withRacingWriter<T extends DbExecutor>(
  db: T,
  depth: number,
  arrive: (executor: DbExecutor) => Promise<void>,
): T {
  let arrived = false;
  const wrap = <E extends DbExecutor>(executor: E, left: number): E =>
    new Proxy(executor, {
      get(target, property) {
        if (property === "transaction") {
          return async <R>(run: (tx: DbExecutor) => Promise<R>) => {
            if (left === 0 && !arrived) {
              arrived = true;
              await arrive(target);
            }
            return target.transaction((tx) => run(left > 0 ? wrap(tx, left - 1) : tx));
          };
        }
        const value = Reflect.get(target, property, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  return wrap(db, depth);
}
