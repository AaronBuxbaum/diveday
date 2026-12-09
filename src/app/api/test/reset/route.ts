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
import {
  clearNavigationGates,
  e2eTestRouteAuthorized,
  testRouteRefused,
} from "@/features/platform/e2e-test-routes";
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
export async function POST(request: Request) {
  if (!e2eTestRouteAuthorized(request)) return testRouteRefused();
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
  // Clear any disposable demo shops earlier tests minted via "Try the live
  // demo", so they don't accumulate and bloat the shared test database. Its
  // foreign-key checks run by set, not per row.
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
}

/**
 * The tables this reset left dead tuples in: a replay's, plus a purge's when
 * it can name them. Null asks for the whole database.
 */
function vacuumTables(replayed: string[] | null, purged: DemoPurge): string[] | null {
  if (replayed === null) return null;
  if (purged.shops === 0) return replayed;
  if (purged.deletedFrom === null) return null;
  return [...new Set([...replayed, ...purged.deletedFrom])].sort();
}

/**
 * Hand the rows this reset just deleted back to the page allocator, and give
 * the planner fresh statistics for the rows it wrote back.
 *
 * **Analyze, not only vacuum.** PGlite has no autovacuum daemon, so nothing
 * else ever refreshes the statistics of a table a reset just deleted and
 * re-inserted. Planned on stale ones, the Orders ledger's union (`pagedOrdersByDay`)
 * went from ~40ms to ~1.4s per render, every render of the Orders index, which
 * is also where every add-panel refusal lands: four landings of that
 * were most of a 15s test budget. Real Postgres autoanalyzes; this keeps the
 * e2e database planning the way production does, for ~100ms a reset.
 *
 * A reset deletes and re-inserts ~4,400 rows and PGlite ships no autovacuum
 * worker, so without this every call leaves its dead tuples and ~2MB of heap
 * behind: one worker server serves this endpoint once per test, and every
 * sequential scan inside the reset slows with the heap until the per-test
 * budget goes to the reset alone, which reads as a flake that moves between
 * runs. Vacuuming here holds it flat, ~1.2s per reset however long the server
 * lives. Plain VACUUM, not FULL: FULL rewrites every table under an exclusive
 * lock, which costs far more than it saves.
 *
 * Route-local rather than inside `resetDemoSchedule`, because that function is
 * also what the in-app "reset demo shop" action calls against real Postgres,
 * where autovacuum already does this and `VACUUM` needs privileges no request
 * should assume. This endpoint is e2e-only behind two independent guards.
 *
 * The real shops onboarding specs create are left alone, and measurably cost
 * nothing: a long run's slowdown tracks the machine's load, not the shop count.
 * Do not widen this route into "delete every shop that is not blue-mantis": that
 * puts a delete-everything-else primitive behind a test route, the opposite of
 * every other delete path here. Unowned onboarding specs owe **slugs unique per
 * run** (`Date.now()` + pid); the onboardForm fixture tears down exactly its own
 * signup instead.
 */
async function reclaimDeadTuples(
  db: Awaited<ReturnType<typeof getDb>>,
  tables: string[] | null,
): Promise<void> {
  // Postgres refuses VACUUM inside a transaction block, so it is deliberately
  // not wrapped in one. A failure here is never worth failing a reset over —
  // the fixture is already restored by this point, and the only cost of
  // skipping it is the slow growth this exists to prevent.
  try {
    // A replay names the tables it deleted seeded rows from and wrote them
    // back to, which is where a round's dead tuples are: vacuuming those
    // alone cost a fraction of the whole database (catalogs and the
    // snapshot's own copies included) on the same loaded box. A purge of
    // minted shops adds the tables it deleted from, which skipped ~200ms of
    // catalog vacuuming per reset after a minting test. The few rows a
    // spec wrote elsewhere wait for the next whole vacuum, which a real reset
    // or a purge that fell back to its triggers still runs.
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
