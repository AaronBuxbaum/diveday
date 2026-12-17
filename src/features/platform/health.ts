import { sql } from "drizzle-orm";
import { getDb } from "@/db/client";
import type { PlatformComponentState } from "@/features/platform/platform-status";

/**
 * `select 1` through the shared `getDb()` pool, so green means the pool requests use. Only `/status` calls it: a Route 53 check every few seconds would keep serverless compute from ever scaling to zero (ADR 20260919-health-check-does-not-wake-the-database).
 * Never throws and never returns driver text, which can carry host, user and password.
 */
export async function checkDatabase(): Promise<PlatformComponentState> {
  try {
    const db = await getDb();
    await db.execute(sql`select 1`);
    return "up";
  } catch {
    return "down";
  }
}
