import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb } from "@/db/client";
import { DEMO_SHOP_SLUG } from "@/db/demo/demo-shop";
import { getShopBySlug } from "@/db/shop-setup/shops";
import {
  type DemoPurge,
  type DemoReset,
  purgeMintedDemoShopsWithoutTriggers,
  resetDemoFromSnapshot,
} from "@/features/demo/demo-reset-snapshot";
import { clearNavigationGates, defineTestRoute } from "@/features/platform/e2e-test-routes";
import { expireShopRowsCaches } from "@/features/platform/runtime-cache";
import { restoreBootClock } from "@/features/platform/test-clock";

/**
 * Resets the seeded demo shop's schedule to its canonical fixture state.
 * Exists only for e2e test isolation (e2e/fixtures.ts calls this before
 * every test, including unauthenticated ones, so it deliberately doesn't
 * require a staff session the way resetDemoAction does). The isDemo check
 * below keeps it from ever touching a non-demo shop even if DEMO_SHOP_SLUG's
 * target ever changed.
 *
 * It wipes and reseeds data, so it must never be reachable in a real
 * deployment — see `e2eTestRouteAuthorized` for the two independent guards
 * (env-var predicate + `DIVEDAY_E2E_SECRET` bearer token) enforcing that.
 *
 * The schedule comes back from a copy taken on this server's first reset, not
 * from a re-seed (`src/features/demo/demo-reset-snapshot.ts.ts`, ADR
 * 20261024-e2e-reset-replays-a-snapshot): the re-seed was most of a reset's
 * 1.2s on an idle runner and 4-5s under load. The response says how it was
 * served and what each step cost, in a `Server-Timing` header and in the body,
 * so a slow reset can be read off any request log.
 */
export const POST = defineTestRoute(async () => {
  clearNavigationGates();
  const startedAt = performance.now();
  // The clock is a fact the reset restores, ahead of the rows: a test that moved
  // it (the `clock` fixture) must not hand the next test a later day.
  restoreBootClock();
  // Cached reads of a shop's rows (the shopfront's month sightings) are read
  // afresh after the rows come back, not served from an earlier test's view.
  expireShopRowsCaches();
  const db = await getDb();
  const shop = await getShopBySlug(db, DEMO_SHOP_SLUG);
  let reset: DemoReset | null = null;
  if (shop?.isDemo) {
    // Browser tests rely on the canonical demo's historical orders and trips
    // as well as its schedule, so the copy is of the full customer-facing
    // demo (`{ history: true }`), not the lean unit-test default.
    reset = await resetDemoFromSnapshot(db, shop.id);
  }
  const mode = reset?.mode ?? "skipped";
  const resetAt = performance.now();
  // Clear any disposable demo shops earlier tests minted via "Try the live demo", so they don't
  // accumulate and bloat the shared test database.
  const purged = await purgeMintedDemoShopsWithoutTriggers(db);
  const purgedAt = performance.now();
  await reclaimDeadTuples(db, vacuumTables(reset?.wrote ?? null, purged));
  const doneAt = performance.now();
  const timing = {
    reset: resetAt - startedAt,
    purge: purgedAt - resetAt,
    vacuum: doneAt - purgedAt,
    total: doneAt - startedAt,
  };
  return NextResponse.json(
    { ok: true, mode, ms: Math.round(timing.total) },
    {
      headers: {
        "Server-Timing": [
          `reset;dur=${timing.reset.toFixed(1)};desc="${mode}"`,
          `purge;dur=${timing.purge.toFixed(1)}`,
          `vacuum;dur=${timing.vacuum.toFixed(1)}`,
          `total;dur=${timing.total.toFixed(1)}`,
        ].join(", "),
      },
    },
  );
});

/** The tables this reset left dead tuples in: a replay's, plus a purge's when it can name them. */
function vacuumTables(replayed: string[] | null, purged: DemoPurge): string[] | null {
  if (replayed === null) return null;
  if (purged.shops === 0) return replayed;
  if (purged.deletedFrom === null) return null;
  return [...new Set([...replayed, ...purged.deletedFrom])].sort();
}

/**
 * Hand the rows this reset just deleted back to the page allocator, and give the planner fresh
 * statistics for the rows it wrote back.
 */
async function reclaimDeadTuples(
  db: Awaited<ReturnType<typeof getDb>>,
  tables: string[] | null,
): Promise<void> {
  // Postgres refuses VACUUM inside a transaction block, so it is deliberately not wrapped in one.
  try {
    // A replay names the tables it deleted seeded rows from and wrote them back to, which is where
    // a round's dead tuples are: vacuuming those alone cost a fraction of the whole database
    // (catalogs and the snapshot's own copies included) on the same loaded box.
    await db.execute(
      tables && tables.length > 0
        ? sql.raw(
            `vacuum (analyze) ${tables.map((table) => `public."${table.replaceAll('"', '""')}"`).join(", ")}`,
          )
        : sql`vacuum (analyze)`,
    );
  } catch {
    // Nothing to do: a runtime without VACUUM still gets a correct reset.
  }
}
