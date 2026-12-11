import { and, asc, eq, inArray, lt, ne, sql } from "drizzle-orm";
import type { AppDb, DbExecutor } from "@/db/client";
import { DEMO_SHOP_SLUG } from "@/db/demo/demo-shop";
import {
  DemoSightingCleanupBlocked,
  refuseEncounteredDockSightings,
} from "@/db/demo/demo-sighting-guard";
import {
  clearCompletedDemoPhotoObligations,
  DEMO_PRIVATE_PHOTO_CLEANUP_REQUIRED,
} from "@/db/demo/private-photo-demo-guard";
import { isTransactionExecutor } from "@/db/platform/query-helpers";
import {
  accountSessions,
  authVerifications,
  includingRemoved,
  peopleWithRemoved,
  shops,
  userAccounts,
} from "@/db/schema";
import { readEnv } from "@/lib/platform/env";
import { log } from "@/lib/platform/log";
import { DAY_MS, nowMs } from "@/lib/time/clock";
import { deleteShopRows } from "./shop-rows";

/**
 * The life and death of a minted demo shop.
 *
 * "Try the live demo" mints a throwaway `isDemo` shop per visitor (ADR
 * 20260724-per-visitor-demo-shops), so something has to clean up after them:
 * a TTL reaper, a hard cascade delete that knows every child table, and an
 * aggregate live-count cap enforced before each mint. The canonical
 * blue-mantis demo and every real shop are never eligible for any of it.
 */

/**
 * How long a minted demo shop may sit untouched before the reaper clears it:
 * seven days since its last sign-in or staff input, not since it was minted.
 */
export const DEFAULT_DEMO_TTL_MS = 7 * DAY_MS;

/**
 * Delete a demo shop and every row it owns, in the foreign-key order
 * `deleteShopRows` derives from the schema. The **global** dive-site catalog is
 * shared across shops and is never touched.
 *
 * Never call this on the canonical blue-mantis demo, or on any shop somebody
 * uses. Its caller is the reaper below, which only ever passes a minted demo
 * (`isDemo`, non-canonical slug). The gated test door also releases fixtures
 * it owns: a real-shaped mint or a signup proven by a test-created setup link
 * held in server memory. A supplied real-shop slug alone is never ownership.
 */
export async function deleteDemoShopCascade(db: DbExecutor, shopId: string): Promise<void> {
  if (!isTransactionExecutor(db)) return db.transaction((tx) => deleteDemoShopCascade(tx, shopId));
  await clearCompletedDemoPhotoObligations(db, shopId);
  await refuseEncounteredDockSightings(db, shopId);
  const accounts = await db
    .select({ id: userAccounts.id, email: userAccounts.email })
    .from(userAccounts)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, userAccounts.personId))
    .where(eq(peopleWithRemoved.shopId, shopId));
  await db
    .delete(authVerifications)
    .where(
      inArray(authVerifications.identifier, [
        ...new Set(accounts.flatMap((row) => [row.id, row.email])),
      ]),
    );
  await deleteShopRows(db, shopId, (_name, rows) => rows);
}

/**
 * When a shop was last used: its latest recorded staff input on any session
 * (`account_sessions.last_human_activity_at`, which a sign-in also sets), or
 * the moment it was minted when nobody ever signed in. A session row outlives
 * its last input by the whole idle limit, which is the reaper's window, so a
 * shop used inside the window always still has the row that says so.
 */
function demoLastActiveAt() {
  return sql<Date>`greatest(${shops.createdAt}, coalesce((select max(${accountSessions.lastHumanActivityAt}) from ${accountSessions} where ${accountSessions.shopId} = ${shops.id}), ${shops.createdAt}))`;
}

/**
 * Clear minted demo shops idle for more than `maxAgeMs` (seven days with no
 * sign-in or staff input; see `demoLastActiveAt`). Selects only `isDemo` shops
 * whose slug is not the canonical demo — so blue-mantis and every real shop are
 * untouchable here — and deletes each in its own transaction so one failure
 * doesn't strand the rest. Time comes through `now` (clock rule); the cron route
 * supplies the TTL from env.
 */
export async function reapExpiredDemoShops(
  db: AppDb,
  opts: { now?: number; maxAgeMs?: number } = {},
): Promise<{ deleted: number; slugs: string[] }> {
  const now = opts.now ?? nowMs();
  const maxAgeMs = opts.maxAgeMs ?? DEFAULT_DEMO_TTL_MS;
  const cutoff = new Date(now - maxAgeMs);

  const expired = await db
    .select({ id: shops.id, slug: shops.slug })
    .from(shops)
    .where(
      and(eq(shops.isDemo, true), ne(shops.slug, DEMO_SHOP_SLUG), lt(demoLastActiveAt(), cutoff)),
    );

  const slugs: string[] = [];
  for (const shop of expired) {
    try {
      await db.transaction(async (tx) => deleteDemoShopCascade(tx, shop.id));
      slugs.push(shop.slug);
    } catch (error) {
      if (error instanceof DemoSightingCleanupBlocked) {
        log("demo_sighting_cleanup_blocked", "warn", { shopId: shop.id });
        continue;
      }
      if (!(error instanceof Error) || error.message !== DEMO_PRIVATE_PHOTO_CLEANUP_REQUIRED)
        throw error;
      log("demo_private_photo_cleanup_pending", "warn", { shopId: shop.id });
    }
  }
  return { deleted: slugs.length, slugs };
}

/**
 * Delete every minted demo shop right now, regardless of age — the canonical
 * blue-mantis demo and all real shops are left alone. The e2e reset uses this so
 * the shared test database doesn't accumulate the disposable shops each "Try the
 * live demo" mints (age-based reaping is unreliable under the frozen e2e clock,
 * since `created_at` is a real wall-clock default).
 */
export async function purgeMintedDemoShops(
  db: AppDb,
  /**
   * How one shop goes, inside its own transaction. The e2e reset passes one
   * that runs this same cascade with its foreign-key triggers settled by set
   * (`src/features/demo/demo-reset-snapshot.ts`).
   */
  deleteShop: (tx: DbExecutor, shopId: string) => Promise<void> = deleteDemoShopCascade,
): Promise<number> {
  const minted = await db
    .select({ id: shops.id })
    .from(shops)
    .where(and(eq(shops.isDemo, true), ne(shops.slug, DEMO_SHOP_SLUG)));
  for (const shop of minted) {
    await db.transaction(async (tx) => deleteShop(tx, shop.id));
  }
  return minted.length;
}

/**
 * Hard ceiling on how many minted demo shops may exist at once — the aggregate
 * bound the per-IP rate limit can't provide.
 * `DEMO_SHOP_MAX_LIVE` overrides it; a non-positive or non-numeric value keeps
 * the default.
 */
export const DEFAULT_DEMO_SHOP_MAX_LIVE = 200;

function mintedDemoCap(): number {
  const configured = Number(readEnv("DEMO_SHOP_MAX_LIVE"));
  return Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_DEMO_SHOP_MAX_LIVE;
}

/**
 * Evict the longest-idle minted demos until there is room for one more under the cap.
 * Only minted demos are ever eligible — the canonical blue-mantis demo (by slug)
 * and every real shop (`isDemo:false`) are excluded, so this can never delete a
 * real tenant. When the caller supplies a transaction, eviction and the new
 * mint can commit together. A root-handle call commits the eviction separately.
 *
 * **`id` breaks the `createdAt` tie, and that second key is load-bearing.** Two
 * demos minted inside the same clock tick sort equally on `createdAt` alone,
 * and a query with no total order returns them in whatever sequence the storage
 * engine finds convenient — so *which tenant this function deletes* was
 * unspecified whenever timestamps collided. Rare against a live clock, and
 * permanent under the frozen test clock (src/test/frozen-clock.ts), where every
 * row a test mints shares one instant by construction: `reap-demos.test.ts`
 * asserted a specific victim and passed or failed on row order, which surfaced
 * as a flake only under full-suite load. A deletion is the last place to leave
 * an order to chance.
 */
export async function enforceMintedDemoCap(db: DbExecutor): Promise<void> {
  if (!isTransactionExecutor(db)) return db.transaction((tx) => enforceMintedDemoCap(tx));
  const cap = mintedDemoCap();
  const live = await db
    .select({ id: shops.id })
    .from(shops)
    .where(and(eq(shops.isDemo, true), ne(shops.slug, DEMO_SHOP_SLUG)))
    // diveday:allow-time-id-order: an eviction order, not a list; the id makes it total (above).
    .orderBy(asc(demoLastActiveAt()), asc(shops.id));
  let remaining = live.length - (cap - 1);
  let protectedShop: DemoSightingCleanupBlocked | undefined;
  for (const shop of live) {
    if (remaining <= 0) break;
    try {
      // A savepoint restores the entire failed cleanup before trying another shop.
      await db.transaction((tx) => deleteDemoShopCascade(tx, shop.id));
      remaining--;
    } catch (error) {
      if (!(error instanceof DemoSightingCleanupBlocked)) throw error;
      protectedShop = error;
    }
  }
  // Do not mint beyond the cap when no more eligible shops remain. The caller
  // must let this error escape the enclosing transaction to roll back evictions.
  if (remaining > 0) throw protectedShop ?? new Error("Demo shop capacity unavailable");
}
