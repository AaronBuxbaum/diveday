import { openAsBlob } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import { drizzle as drizzleNodePostgres } from "drizzle-orm/node-postgres";
import type { PgAsyncDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { Pool } from "pg";
import {
  getDbPoolConfig,
  listenForPoolErrors,
  retryConnectOnce,
} from "@/lib/platform/db-pool-config";
import { readEnv } from "@/lib/platform/env";
import { queryTimingLogger, withStatementTiming } from "@/lib/platform/observability/query-timing";
import { nowMs } from "@/lib/time/clock";
import { closePglite } from "./platform/close-pglite";
import { withExplicitSslMode } from "./platform/connection-string";
import { acquireDataDirLock } from "./platform/data-dir-lock";
import { type E2eDbSnapshot, e2eDbSnapshotTakenAt } from "./platform/e2e-snapshot";

// drizzle 1.0 moved relational config out of the driver `schema` option
// (into `defineRelations`); we build queries through `.select()/.from()`, which
// take their types from the tables, so the db is typed by its driver alone.
type QueryRows<Row> = { rows: Row[]; rowCount?: number | null };
type UntypedRows = QueryRows<Record<string, unknown>>;
interface AppQueryResultHKT extends PgQueryResultHKT {
  type: [this["row"]] extends [never]
    ? QueryRows<never>
    : [this["row"]] extends ["unknown"]
      ? UntypedRows | UntypedRows[]
      : QueryRows<this["row"]>;
}
export type AppDb = PgAsyncDatabase<AppQueryResultHKT> & { $client: Pool | PGlite };
type TransactionCallback = Parameters<AppDb["transaction"]>[0];
export type AppTransaction = TransactionCallback extends (tx: infer T) => Promise<unknown>
  ? T
  : never;
/** Query services may accept either the app database or its transaction boundary. */
export type DbExecutor = AppDb | AppTransaction;

// Survive Next.js dev-server HMR: module state resets on reload, globalThis doesn't.
declare global {
  var divedayDbPromise: Promise<AppDb> | undefined;
}
const globalForDb = globalThis;

/**
 * Embedded Postgres (PGlite) and Neon Postgres are both bootstrapped with the
 * seeded demo shop on first connection. Production migrations still run
 * out-of-band via `pnpm db:migrate`; this seed is the required demo fixture,
 * not schema migration work.
 *
 * A failed cold start must not poison this process forever (CR-010): if
 * `init()` rejects, the `.catch` clears the memoized promise before
 * rethrowing, so the *next* `getDb()` call gets a fresh attempt instead of
 * permanently returning the same rejected promise.
 */
export function getDb(): Promise<AppDb> {
  globalForDb.divedayDbPromise ??= init().catch((error: unknown) => {
    globalForDb.divedayDbPromise = undefined;
    throw error;
  });
  return globalForDb.divedayDbPromise;
}

/**
 * The demo bootstrap, loaded when a database is first opened rather than when
 * this module is. `client.ts` is imported by every route that touches the
 * database, and the bootstrap's graph reaches the seed, the demo keeper and
 * through them most of `src/db` — which imports `getDb` back from here. A
 * static edge put this module, the one that owns boot order, in a 26-file
 * import cycle with the Stripe providers and the trips modules
 * (`scripts/check-import-cycles.mjs`); a dynamic one runs after this module has
 * finished evaluating, so the cycle cannot decide evaluation order. It also
 * keeps the bootstrap out of the module closure of every route that never
 * opens a cold database.
 */
function loadBootstrap() {
  return import("./platform/dev-bootstrap");
}

/**
 * Open the database this process will use for its lifetime.
 *
 * **PGlite takes no lock on its data directory**, in process or across
 * processes. Two openers of the same `.pglite` do not error, do not warn and do
 * not block — they fork the database, each seeing only its own writes, and
 * whichever closes last lands its copy on disk over the other's. Verified by
 * experiment: two processes, forty committed rows each, neither
 * observing the other, one set surviving and no output from anybody.
 *
 * The file-backed branch below therefore takes one from outside PGlite, so a
 * `pnpm build` beside a running `pnpm dev` is a refusal naming the process to
 * stop rather than silent data loss — `src/db/platform/data-dir-lock.ts` carries the
 * mechanism and what it cannot reach (ADR 20260903-one-process-per-pglite-directory).
 * `pnpm db:reset` refuses on the same grounds from the other side.
 *
 * The in-memory branch takes no lock and needs none: every process gets its own
 * database, which is the isolation the e2e and visual fleets are built on.
 */
async function init(): Promise<AppDb> {
  const databaseUrl = readEnv("DATABASE_URL");
  if (databaseUrl) {
    const pool = new Pool({
      connectionString: withExplicitSslMode(databaseUrl),
      // Sized for serverless: every concurrent cold instance gets its own
      // `Pool`, so pg's un-tuned default (`max: 10`, no timeouts) multiplies
      // badly against Neon's shared per-database connection cap. See
      // src/lib/platform/db-pool-config.ts for the reasoning behind each value and
      // their env-var overrides.
      ...getDbPoolConfig(),
    });
    // Before anything can check a client out: an idle client's error with no
    // listener is an uncaught exception that ends the process.
    listenForPoolErrors(pool);
    // A connection that times out (a suspended Neon compute waking up) is tried once more before
    // anyone sees an error; a statement never is (src/lib/platform/db-pool-config.ts, H-20261023-no-always-on-database).
    retryConnectOnce(pool);
    // Same schema, same query-builder surface as the PGlite driver below;
    // the driver classes differ only in how they execute over the wire.
    // Every statement timed at the driver for the render's `db_ms`
    // (`withStatementTiming`); the logger counts them.
    const db = drizzleNodePostgres({
      client: withStatementTiming(pool),
      logger: queryTimingLogger,
    });
    try {
      const { seedProductionDb, takeSeedLock } = await loadBootstrap();
      await seedProductionDb(db, {
        lock: async (tx) => {
          await takeSeedLock(tx);
        },
      });
    } catch (error) {
      // The transaction failed before the pool was ever handed back to a
      // caller — nothing else will ever close it, so a repeated failed cold
      // start would otherwise leak one connection per attempt.
      await pool.end().catch(() => undefined);
      throw error;
    }
    return db;
  }

  return openLocalDb(readEnv("PGLITE_DATA_DIR") ?? ".pglite", { databaseUrl });
}

/**
 * The embedded-database half of {@link init}, opened, migrated and seeded.
 *
 * Exported with its steps injectable for one reason: the failure path is the
 * interesting one and cannot otherwise be reached from a test. A migration that
 * throws must leave **nothing** behind — not the ~170 MB PGlite instance, and
 * not the directory lock — because `getDb()` clears its memo on a rejection, so
 * the next request opens another one. Without the cleanup, a database that
 * fails to migrate stacks an instance per retry for as long as anything keeps
 * asking, and holds a lock naming a live process while doing it.
 */
export async function openLocalDb(
  dataDir: string,
  {
    databaseUrl,
    runMigrate = async (db) => {
      await migrate(db, { migrationsFolder: "drizzle" });
    },
  }: { databaseUrl?: string; runMigrate?: (db: PgliteDatabase) => Promise<void> } = {},
): Promise<AppDb> {
  // One process at a time on a directory on disk — see `src/db/platform/data-dir-lock.ts`
  // for why PGlite needs that from outside itself. Taken before the client is
  // constructed, because after it there is already a second copy of the
  // database in memory. The in-memory branch is skipped: every process gets its
  // own database there, which is the isolation the e2e fleet is built on.
  const releaseDataDirLock = dataDir === "memory" ? undefined : acquireDataDirLock(dataDir);
  // `client` is assigned *inside* the try, so a constructor that throws still
  // drops the lock. Built the other way round it left a lock naming this very
  // process — alive, therefore believed — and every later attempt in the same
  // process refused to open the database it had locked against itself.
  let client: PGlite | undefined;
  try {
    // pg_trgm backs the trigram GIN search indexes (CR-018), unaccent the accent-blind name
    // search over them, and btree_gist the
    // gear-reservation exclusion constraint (ADR 20260815-minimal-gear-register)
    // — PGlite bundles each extension's wasm but only loads it when explicitly
    // requested here, unlike Neon/real Postgres where CREATE EXTENSION alone is
    // enough.
    const snapshot = dataDir === "memory" ? e2eDbSnapshotTakenAt(nowMs()) : null;
    if (snapshot) {
      client = await hydrateFromSnapshot(snapshot);
      return drizzle({ client: withStatementTiming(client), logger: queryTimingLogger });
    }
    client =
      dataDir === "memory"
        ? new PGlite({ extensions: { pg_trgm, btree_gist, unaccent } })
        : new PGlite(dataDir, { extensions: { pg_trgm, btree_gist, unaccent } });
    const db = drizzle({ client: withStatementTiming(client), logger: queryTimingLogger });
    await runMigrate(db);
    // No advisory lock here, because a Postgres advisory lock is a *database*
    // lock and each opener of this directory has its own database — see
    // `src/db/platform/data-dir-lock.ts`, which is where that race is actually stopped.
    // The fast-path skip and the transactional atomicity are the same as the
    // Postgres branch above, and both still earn their keep across dev-server
    // restarts against a persisted `.pglite`.
    const { refreshPgliteDemo, seedProductionDb } = await loadBootstrap();
    await seedProductionDb(db);
    await refreshPgliteDemo(db, databaseUrl);
    return db;
  } catch (error) {
    // Nothing has been handed to a caller, so nothing else will ever close this
    // client or drop this lock. `getDb()` clears its memo on a rejection, so
    // the *next* request builds another one: without this, a database that
    // fails to migrate stacks a fresh ~170 MB PGlite instance — and an
    // un-droppable lock — on every retry, for as long as anything keeps asking.
    if (client) await closePglite(client).catch(() => undefined);
    releaseDataDirLock?.();
    throw error;
  }
}

async function hydrateFromSnapshot(snapshot: E2eDbSnapshot): Promise<PGlite> {
  const client = new PGlite({
    loadDataDir: await openAsBlob(snapshot.database),
    extensions: { pg_trgm, btree_gist, unaccent },
  });
  try {
    await client.waitReady;
    await client.query("select 1 from shops limit 1");
    return client;
  } catch (cause) {
    await closePglite(client).catch(() => undefined);
    throw new Error(`The e2e database snapshot ${snapshot.database} did not load`, { cause });
  }
}

/** Fresh in-memory database for tests: migrated, unseeded, isolated per call. */
export async function createTestDb(): Promise<AppDb> {
  const db = drizzle({ client: new PGlite({ extensions: { pg_trgm, btree_gist, unaccent } }) });
  await migrate(db, { migrationsFolder: "drizzle" });
  return db;
}
