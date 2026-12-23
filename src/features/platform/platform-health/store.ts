import { and, eq, sql } from "drizzle-orm";
import { type AppDb, getDb } from "@/db/client";
import { platformSignals, userAccounts } from "@/db/schema";
import { errorClassToken } from "@/lib/platform/error-token";
import { log } from "@/lib/platform/log";
import {
  cronSignalId,
  PLATFORM_SIGNALS,
  type PlatformSignalId,
  type SignalReading,
  type StoredSignal,
} from "./rules";

async function upsertSignals(db: AppDb, rows: (typeof platformSignals.$inferInsert)[]) {
  await db
    .insert(platformSignals)
    .values(rows)
    .onConflictDoUpdate({
      target: platformSignals.id,
      set: {
        ok: sql`excluded.ok`,
        asOf: sql`excluded.as_of`,
        count: sql`excluded.count`,
        reason: sql`excluded.reason`,
        checkedAt: sql`excluded.checked_at`,
      },
    });
}

export async function recordPlatformSignals(
  db: AppDb,
  readings: Readonly<Record<PlatformSignalId, SignalReading>>,
  now: Date,
): Promise<void> {
  await upsertSignals(
    db,
    PLATFORM_SIGNALS.map((id) => ({ id, ...readings[id], checkedAt: now })),
  );
}

export async function listPlatformSignals(db: AppDb): Promise<StoredSignal[]> {
  return db.select().from(platformSignals);
}

/** Records a scheduled pass's good run. Never throws: a pass that worked must not fail on its own receipt. */
export async function noteCronOk(name: string, now: Date): Promise<void> {
  try {
    const reading = { ok: true, asOf: now, count: null, reason: null, checkedAt: now };
    await upsertSignals(await getDb(), [{ id: cronSignalId(name), ...reading }]);
  } catch (error) {
    log("platform_health.cron_unrecorded", "warn", {
      scan: name,
      errorName: errorClassToken(error),
    });
  }
}

/** The signed-in person's own login address, and whether they have proven it is theirs. */
export async function accountAddress(db: AppDb, personId: string) {
  const [account] = await db
    .select({ email: userAccounts.email, emailVerified: userAccounts.emailVerified })
    .from(userAccounts)
    .where(and(eq(userAccounts.personId, personId), eq(userAccounts.status, "active")))
    .limit(1);
  return account ?? null;
}
