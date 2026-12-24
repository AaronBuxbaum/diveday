import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, inject, onTestFinished } from "vitest";
import { type AppDb, createTestDb } from "@/db/client";
import { closePglite } from "@/db/platform/close-pglite";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { appDb, pgliteOf } from "./app-db";
import { templateBytes as readTemplateBytes, type TemplateVariant } from "./db-template";
import { checkJsonReads } from "./json-columns";
import { openRollbackTransaction } from "./rollback-transaction";
import { expectSeatSourcesToAddUp } from "./seat-source-check";

checkJsonReads();

declare module "vitest" {
  export interface ProvidedContext {
    divedayTemplateGeneration?: string;
  }
}

// Keep Vitest context out of the standalone reader and profiling command.
function templateBytes(variant: TemplateVariant) {
  return readTemplateBytes(variant, inject("divedayTemplateGeneration"));
}

/**
 * Close the test's PGlite when the test finishes.
 *
 * Every `seededTestDb()` call spins up a fresh embedded Postgres, and each one
 * pins ~250MB of resident memory. Left open, a single file's worth of tests
 * (~20) leaks multiple gigabytes into its Vitest worker, and the resulting GC
 * pressure drags every subsequent hydration from ~0.5s toward multiple seconds
 * — a cost that compounds as the suite grows. Releasing the instance the
 * moment the test that owns it ends keeps a worker's memory flat and its
 * hydrations warm. `onTestFinished` runs after both the test body and its
 * assertions, so the database stays live for the whole test.
 */
function closeWhenTestFinishes(client: PGlite): void {
  onTestFinished(async () => {
    await closePglite(client);
  });
}

/**
 * Migrated but *unseeded* in-memory PGlite database, closed when the owning
 * test finishes.
 *
 * Hydrated from the `empty` snapshot for the same reason the seeded helpers
 * hydrate from theirs: replaying the migrations per test costs ~3.5s against a
 * hydration's fraction of a second. That was invisible while it looked like a
 * seeding cost — `src/db/seed/index.test.ts`'s atomic-rollback test measured 5.4s, of
 * which the migration replay was 3.5s and the two seeds the test is actually
 * about were 1.0s each.
 *
 * Prefer this over importing `createTestDb` from `@/db/client` directly: that
 * factory has no lifecycle hook, so a test using it pins its ~250MB embedded
 * Postgres for the rest of the worker's life. See {@link closeWhenTestFinishes}.
 */
export async function unseededTestDb(): Promise<AppDb> {
  const db = await unseededTestDbWithoutTeardown();
  closeWhenTestFinishes(pgliteOf(db));
  return db;
}

async function unseededTestDbWithoutTeardown(): Promise<AppDb> {
  const bytes = await templateBytes("empty");
  if (!bytes) {
    warnAboutFullPrice("empty");
    const db = await createTestDb();
    return db;
  }
  const client = new PGlite({
    loadDataDir: templateBlob("empty", bytes),
    extensions: { pg_trgm, btree_gist, unaccent },
  });
  return drizzle({ client });
}

// The snapshot is tens of megabytes and hydration wraps it in a Blob every
// time. PGlite only reads the Blob (via `.arrayBuffer()`), never consumes it,
// so one Blob per worker per variant serves every hydration — rebuilding it per
// call cost ~57ms each across ~900 db-backed tests. Same globalThis-keyed
// per-worker caching as the bytes themselves (db-template.ts).
declare global {
  var divedayTestDbBlob: WeakMap<Uint8Array<ArrayBuffer>, Blob> | undefined;
  var divedayTestDbWarned: Set<TemplateVariant> | undefined;
  var divedayTestFileContexts: Set<FileContext> | undefined;
}

function templateBlob(_variant: TemplateVariant, bytes: Uint8Array<ArrayBuffer>): Blob {
  globalThis.divedayTestDbBlob ??= new WeakMap();
  const cache = globalThis.divedayTestDbBlob;
  const cached = cache.get(bytes);
  if (cached) return cached;
  const blob = new Blob([bytes], { type: "application/x-tar" });
  cache.set(bytes, blob);
  return blob;
}

/**
 * Say it, once per worker per variant.
 *
 * This fallback costs `initdb + migrate` and, for the seeded variants, the demo
 * seed on top — about **8.5 seconds per test** seeded and **3.5 seconds**
 * empty, against a hydration's ~0.7s (db-template.ts) — and until now it said
 * nothing at all. A file that quietly takes that path does not fail; it runs
 * twelve times slower, and the first thing anyone sees is a test tripping
 * Vitest's 20-second ceiling with no clue why, on a run that was fine
 * yesterday. Both known causes (a foreign config that skips global setup, and a
 * snapshot a parallel invocation is rewriting) are one line of explanation
 * away, and neither is guessable from a timeout.
 *
 * Once per worker per variant, not per test: a warning printed ~900 times is
 * scrolled past like the silence it replaced.
 */
function warnAboutFullPrice(variant: TemplateVariant): void {
  globalThis.divedayTestDbWarned ??= new Set();
  if (globalThis.divedayTestDbWarned.has(variant)) return;
  globalThis.divedayTestDbWarned.add(variant);
  const cost =
    variant === "empty"
      ? "migrating each test from scratch (~3.5s"
      : "seeding each test from scratch (~8.5s";
  console.warn(
    `test database: no usable "${variant}" template snapshot — ${cost} ` +
      "per test instead of ~0.7s). Expect timeouts. Either Vitest's global setup did not " +
      "run (a foreign config or a direct runner), or the snapshot under " +
      "node_modules/.cache/diveday is missing, empty, or being rewritten by a parallel run. " +
      "See src/test/db-template.ts.",
  );
}

/**
 * Fresh in-memory PGlite database seeded with the demo dataset. Each call
 * hydrates its own isolated database from the snapshot built by the Vitest
 * global setup (see db-template.ts) — do not cache or share a single instance
 * across tests. `{ history: true }` hydrates from the second snapshot, the one
 * carrying seed/index.ts's trailing-quarter back-fill. The instance is closed
 * automatically when the owning test finishes.
 */
export async function seededTestDb(options: { history?: boolean } = {}): Promise<AppDb> {
  const variant: TemplateVariant = options.history ? "history" : "lean";
  const bytes = await templateBytes(variant);
  if (!bytes) {
    // Global setup didn't run (foreign config / direct runner), or the snapshot
    // was unreadable: pay full price, building the same dataset the missing
    // snapshot would have held.
    warnAboutFullPrice(variant);
    const db = await createTestDb();
    const { seedDemo } = await import("@/db/seed");
    await seedDemo(db, variant);
    closeWhenTestFinishes(pgliteOf(db));
    return db;
  }
  const client = new PGlite({
    loadDataDir: templateBlob(variant, bytes),
    extensions: { pg_trgm, btree_gist, unaccent },
  });
  closeWhenTestFinishes(client);
  return drizzle({ client });
}

/** As {@link seededTestDb}, plus the seeded "blue-mantis" demo shop row. */
export async function seededShopContext(options: { history?: boolean } = {}) {
  const db = await seededTestDb(options);
  const shop = await getShopBySlug(db, "blue-mantis");
  if (!shop) throw new Error('seeded demo shop "blue-mantis" missing');
  return { db, shop };
}

/**
 * One PGlite per **file**, and one transaction per test that is rolled back
 * afterwards.
 *
 * `seededShopContext()` hydrates a fresh database per test at ~0.6-0.9s each,
 * and that hydration is most of the unit suite's wall-clock (once measured at
 * 849 of 988 test-seconds). The template already made this ten times cheaper than
 * migrating per test; what is left is structural, and the only way past it is
 * to stop hydrating per test.
 *
 * Isolation is preserved by the transaction, not by the database: each test
 * gets an `AppDb` that is really a transaction handle, and every row it writes
 * is undone before the next test starts. Query code needs no change — the
 * handle is the same type.
 *
 * ## When NOT to use this
 *
 * The rollback is the whole mechanism, so anything that needs a *committed*
 * database, or its own transaction semantics, must stay on
 * {@link seededShopContext}:
 *
 * - **A test that opens its own transaction** gets a savepoint instead of a
 *   top-level one. Usually equivalent, and not always — which is why the
 *   money-path files were written against a fresh database on purpose.
 * - **`FOR UPDATE` and the concurrency races.** Two statements inside one
 *   transaction cannot contend with each other, so a race test would pass
 *   without proving anything, which is worse than failing.
 * - **A test that asserts on `now()`-stamped columns.** Postgres freezes
 *   `now()` at the start of a transaction, so every `defaultNow()` row a test
 *   writes carries the same instant. `dbNow()` reads that same frozen clock,
 *   so a test using it stays consistent — but one comparing two writes
 *   *expecting* them to differ will not see a difference.
 * - **A test that catches a constraint violation and keeps querying.** The
 *   violation aborts the wrapping transaction, and every read after it fails
 *   with "current transaction is aborted" — a failure about the harness, not
 *   the code. Likewise `VACUUM`, which refuses to run in a transaction block.
 *
 * One such test need not keep its whole file off this context: the file takes
 * `fileScopedShopContext()` and that test takes its own
 * `await seededShopContext()`, saying why in a comment (`gear-items.test.ts`
 * and `check-in.test.ts` do). A test that wants a *second* booking or tenant
 * usually needs a second row in the same database, not a second database.
 *
 * The rule, short: **read-heavy files that commit nothing.** If a file's tests
 * only read the seeded fixture and write rows they then read back, this is
 * safe; if the file's subject is transactions, money, or concurrency, it is
 * not, and the file says so in a comment where it declines.
 */
export function fileScopedShopContext(
  options: {
    history?: boolean;
    /**
     * Treat the seeded shop as a real one for this file. A demo shop sends no
     * mail (`DEMO_SHOP_HELD_DELIVERY`), so a file that fakes SES and expects a
     * send says so here; the flag is flipped inside each test's rolled-back
     * transaction.
     */
    realShop?: boolean;
    committedBeforeTests?: (db: AppDb) => Promise<void>;
  } = {},
) {
  let shop: Awaited<ReturnType<typeof getShopBySlug>>;
  const context = fileScopedDbContext(
    async () => {
      const db = await seededTestDbWithoutTeardown(options);
      shop = await getShopBySlug(db, "blue-mantis");
      if (!shop) {
        await closePglite(pgliteOf(db));
        throw new Error('seeded demo shop "blue-mantis" missing');
      }
      await options.committedBeforeTests?.(db);
      return db;
    },
    options.realShop
      ? async (db) => {
          await db.execute(sql`update shops set is_demo = false where slug = 'blue-mantis'`);
        }
      : undefined,
  );
  return registerFileContext({
    get db() {
      return context.db;
    },
    get shop(): TestShop {
      if (!shop) throw new Error("fileScopedShopContext: read outside a test");
      return shop;
    },
  });
}

type FileContext = { readonly db: AppDb; readonly shop?: TestShop };
export type TestShop = NonNullable<Awaited<ReturnType<typeof getShopBySlug>>>;

globalThis.divedayTestFileContexts ??= new Set();
const fileContexts = globalThis.divedayTestFileContexts;

function registerFileContext<Context extends FileContext>(context: Context): Context {
  fileContexts.add(context);
  afterAll(() => {
    fileContexts.delete(context);
  });
  return context;
}

export function theFileContext(): FileContext {
  const [only, ...others] = fileContexts;
  if (!only || others.length > 0) {
    throw new Error(
      `this file has ${fileContexts.size} file-scoped databases; the harness's getDb needs exactly one (fileScopedShopContext() or fileScopedEmptyContext() at the top of the file), or a test's own vi.mocked(getDb).mockResolvedValue(db)`,
    );
  }
  return only;
}

/** Empty counterpart for read-only projections, never transaction/locking subjects. */
export function fileScopedEmptyContext(
  options: { committedBeforeTests?: (db: AppDb) => Promise<void> } = {},
) {
  return registerFileContext(
    fileScopedDbContext(async () => {
      const db = await unseededTestDbWithoutTeardown();
      await options.committedBeforeTests?.(db);
      return db;
    }),
  );
}

function fileScopedDbContext(create: () => Promise<AppDb>, prepare?: (db: AppDb) => Promise<void>) {
  let base: AppDb | undefined;
  /** The handle the tests read. Reassigned per test to the live transaction. */
  let current: AppDb | undefined;
  let finish: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    base = await create();
  });

  afterAll(async () => {
    if (base) await closePglite(pgliteOf(base));
    base = undefined;
  });

  beforeEach(async () => {
    const db = base;
    if (!db) throw new Error("fileScopedShopContext: beforeAll did not run");
    const transaction = await openRollbackTransaction((callback) => db.transaction(callback));
    current = appDb(transaction.db);
    finish = transaction.finish;
    await prepare?.(current);
  });

  afterEach(async () => {
    try {
      if (current) await expectSeatSourcesToAddUp(current);
    } finally {
      const rollBack = finish;
      finish = undefined;
      current = undefined;
      await rollBack?.();
    }
  });

  return {
    /** The current test's transaction, typed as the app's own database. */
    get db(): AppDb {
      if (!current) throw new Error("fileScopedShopContext: read outside a test");
      return current;
    },
  };
}

/**
 * {@link seededTestDb} without the per-test close. Only
 * {@link fileScopedShopContext} uses it: its database outlives every test in
 * the file and is closed in `afterAll` instead, and calling `onTestFinished`
 * from `beforeAll` would either throw or close it after the first test.
 */
async function seededTestDbWithoutTeardown(options: { history?: boolean } = {}): Promise<AppDb> {
  const variant: TemplateVariant = options.history ? "history" : "lean";
  const bytes = await templateBytes(variant);
  if (!bytes) {
    warnAboutFullPrice(variant);
    const db = await createTestDb();
    const { seedDemo } = await import("@/db/seed");
    await seedDemo(db, variant);
    return db;
  }
  return drizzle({
    client: new PGlite({
      loadDataDir: templateBlob(variant, bytes),
      extensions: { pg_trgm, btree_gist, unaccent },
    }),
  });
}

/**
 * "Now" as *Postgres* sees it.
 *
 * Columns declared `defaultNow()` are stamped by the database's own clock,
 * which `DIVEDAY_CLOCK` does not reach — `src/lib/time/clock.ts` only freezes the
 * application. So a test that bounds one of those columns ("has this row sat
 * unresolved long enough to count as stuck?") cannot express the bound with
 * `nowMs()`: that compares a frozen instant against a live one, and the row is
 * selected only while the two happen to fall in the right order. It works
 * today because the frozen instant is behind the wall clock, and inverts the
 * day it isn't.
 *
 * Ask the database instead. `dbNow(db) ± window` is the same sentence the test
 * always meant, measured against the clock that actually wrote the column.
 */
export async function dbNow(db: AppDb): Promise<Date> {
  const result = await db.execute<{ now: Date | string }>(sql`select now() as now`);
  const value = result.rows[0]?.now;
  if (!value) throw new Error("dbNow: database returned no now()");
  return value instanceof Date ? value : new Date(value);
}

/** {@link dbNow} shifted by `offsetMs` — the shape these bounds are always written in. */
export async function dbNowPlus(db: AppDb, offsetMs: number): Promise<Date> {
  return new Date((await dbNow(db)).getTime() + offsetMs);
}
