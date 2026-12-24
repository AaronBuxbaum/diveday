import { sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { tripsWithDeleted } from "@/db/schema";
import { seedIfEmpty } from "@/db/seed";
import { upcomingScheduleRange } from "@/db/trips/trips";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext, unseededTestDb } from "@/test/db";
import {
  isDemoShopSeeded,
  refreshPgliteDemo,
  seedProductionDb,
  takeSeedLock,
} from "./dev-bootstrap";

describe("seedProductionDb (cold-start fast path)", () => {
  it("runs the seed on a genuinely fresh database", async () => {
    const db = await unseededTestDb();
    await expect(isDemoShopSeeded(db)).resolves.toBe(false);

    await seedProductionDb(db);

    await expect(isDemoShopSeeded(db)).resolves.toBe(true);
  });

  it("skips the lock and the seed once the demo-shop marker is present", async () => {
    const db = await unseededTestDb();
    // Seed once directly (bypassing the fast path under test) so the marker
    // is present before we exercise seedProductionDb.
    await seedIfEmpty(db);
    await expect(isDemoShopSeeded(db)).resolves.toBe(true);

    // The seed and its lock both run inside one transaction, and nothing opens it.
    const transaction = vi.spyOn(db, "transaction");
    const lock = vi.fn(async () => undefined);
    await seedProductionDb(db, { lock });

    expect(lock).not.toHaveBeenCalled();
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe("refreshPgliteDemo", () => {
  it("runs the demo keeper for local PGlite and refuses configured databases", async () => {
    const { db, shop } = await seededShopContext();
    // A playground left alone for four months: every departure is in the past.
    await db.update(tripsWithDeleted).set({
      startsAt: sql`${tripsWithDeleted.startsAt} - interval '120 days'`,
      endsAt: sql`${tripsWithDeleted.endsAt} - interval '120 days'`,
    });
    const lastDeparture = async (executor: AppDb) =>
      (await upcomingScheduleRange(executor, shop.id, nowDate())).last;
    expect(await lastDeparture(db)).toBeNull();

    await refreshPgliteDemo(db, "postgres://configured.example/db");
    expect(await lastDeparture(db)).toBeNull();

    await refreshPgliteDemo(db, "");
    expect(await lastDeparture(db)).not.toBeNull();
  });
});

describe("takeSeedLock", () => {
  /**
   * The Postgres branch of `getDb()` passes this as `seedProductionDb`'s lock.
   * It must be transaction-scoped — held until commit or rollback and then
   * gone — so a process that dies mid-seed can never leave it stuck (CR-010).
   */
  it("holds an advisory lock for the life of the transaction, and no longer", async () => {
    const db = await unseededTestDb();
    const advisoryLocks = async (executor: Pick<typeof db, "execute">) => {
      const result = await executor.execute<{ n: number }>(
        sql`select count(*)::int as n from pg_locks where locktype = 'advisory'`,
      );
      return result.rows[0].n;
    };

    await db.transaction(async (tx) => {
      await takeSeedLock(tx);
      expect(await advisoryLocks(tx)).toBe(1);
    });
    expect(await advisoryLocks(db)).toBe(0);
  });
});
