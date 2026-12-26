import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { SAFETY_FILES_AS_ONE_GLOB } from "./scripts/coverage-safety-files.mjs";
import { TEST_FROZEN_CLOCK } from "./src/test/frozen-clock";
import { literalGlob, partitionTestFiles } from "./src/test/projects";
import { CostWeightedSequencer } from "./src/test/shard-sequencer";

/**
 * Every test file, sorted into the project that runs it by what the file needs
 * (a database, a DOM, a module registry of its own), read from its source. The
 * rules and their reasoning are in src/test/projects.ts.
 */
const groups = partitionTestFiles(__dirname);
const only = (files: readonly string[]) => files.map(literalGlob);

export default defineConfig({
  plugins: [react()],
  test: {
    // Node is the default; the few component tests that need a DOM opt in with
    // a `// @vitest-environment jsdom` docblock. Booting jsdom for every pure
    // domain-logic file was measurable dead weight.
    environment: "node",
    // Passing tests keep their console output to themselves; a failing test still prints
    // every line it wrote. `src/lib/platform/log.ts` writes a structured JSON line per event on the
    // money and cron paths, and the suite exercises those paths hard — so a green run used
    // to interleave hundreds of `{"time":...,"event":"checkout.retired_stale_quote",...}`
    // lines and their `stdout | file > test name` banners through the dot reporter, which
    // is output nobody reads and everybody pays for (AGENTS.md, "Context economy":
    // successful tooling should be quiet). This is a reporter setting, not a mute: Vitest
    // intercepts `globalThis.console`, so the handful of tests that `vi.spyOn(console, ...)`
    // still observe every call. Pass `--silent=false` to watch a passing test's logs while
    // debugging one.
    silent: "passed-only",
    expect: { requireAssertions: true },
    // Off unless asked for (`--coverage.enabled`). CI's unit shards ask, and the
    // `coverage-floors` job merges their blob reports and checks the branches of
    // each file below (scripts/coverage-floors.mjs, which names the
    // same list; ADR 20261015-coverage-and-mutation-testing). The safety files
    // only: a whole-tree number would mostly measure reachability, which is
    // already near total.
    coverage: {
      provider: "v8",
      include: [SAFETY_FILES_AS_ONE_GLOB],
      reporter: ["json", "text-summary"],
      reportsDirectory: "coverage",
    },
    setupFiles: ["./src/test/setup.ts"],
    // `scripts/` is in scope too: a few repo scripts carry real parsing and
    // formatting logic that nothing else would exercise (scripts/visual-report-lib.mjs
    // decides whether a reg-suit run compared anything at all), and they belong
    // in the same `pnpm check` gate as the app.
    // `infra/` too: the CDK stack is the only place a credential can leak into a
    // stack output, and nothing else in `pnpm check` synthesizes it — lint and
    // tsc see TypeScript, not a CloudFormation template.
    // The globs live in src/test/projects.ts (`TEST_GLOBS`), which sorts every
    // file they match into exactly one project below. No `include` here: a
    // project extending the root *concatenates* arrays, so a root include
    // would put every file back into every project.
    // The ceiling for pure logic, which is most of the suite. `src/db/**`
    // hydrates an embedded Postgres per test and gets its own, longer one from
    // `src/test/db-timeout.ts` — read that before changing this number, and do
    // not raise this one to solve a database test's problem (issue #1306).
    testTimeout: 20_000,
    // The same ceiling for hooks, because `fileScopedShopContext` moved the
    // hydration *out* of the test body and into `beforeAll` (src/test/db.ts).
    // Vitest's hook default is 10s, so without this the identical work — one
    // template hydration — silently got half the budget it had while it lived
    // inside a test. This is not widening a timeout to paper over a flake: the
    // work did not grow, it moved, and the budget follows it. It gets *rarer*
    // at the same time, since a file now hydrates once instead of once per
    // test. `src/db/**` raises both together, for the same reason.
    hookTimeout: 20_000,
    // Back to Vitest 4's own default after a worker_threads-specific PGlite
    // failure finally surfaced — the exact condition the "threads" note here
    // named as the one reason to revisit.
    //
    // The symptom is not a test failure. A random one of CI's four shards dies
    // outright:
    //
    //     # Check failed: jit_page_->allocations_.erase(addr) == 1.
    //     v8::internal::ThreadIsolation::UnregisterWasmAllocation(...)
    //     Command was killed with SIGILL (Invalid machine instruction)
    //
    // `ThreadIsolation` is V8's *cross-thread* protection for JIT and WASM code
    // pages, and `jit_page_->allocations_` is one process-global map shared by
    // every thread in the isolate group. Under "threads" all of a worker's test
    // files run in one process, and the only WASM here is PGlite — which every
    // db-backed test instantiates and closes (~900 open/close cycles a run,
    // hundreds per shard, several threads at once). That map is what the CHECK
    // guards, and freeing WASM code from several threads is what trips it.
    // Forks give each file its own process, so there is no shared page table to
    // disagree about.
    //
    // Seen on main at c72ef6d (shard 3/4), on PR #573 at cf14914 (shard 2/4),
    // and on PR #574 at 2b44612 (shard 4/4, where the gear register also loads
    // btree_gist into every test PGlite beside pg_trgm — one more WASM module
    // churning per instance) — different shards each time, so not a test's
    // fault; it never reproduced locally, which is why the fix is reasoned
    // from the crash site rather than from a red run on this machine.
    //
    // The cost is real, and larger than the old note's 13% — measured on this
    // branch rather than inherited: 792s and 802s under "threads", 947s under
    // "forks", so about +20%, or two and a half minutes on a full local run.
    // CI shards four ways, so it lands as ~40s a shard. That buys a signal that
    // means what it says, which is worth more than the minutes: a SIGILL is
    // indistinguishable from a flake, and "just re-run it" is exactly the habit
    // this repo refuses everywhere else.
    //
    // Do not reach for `isolate: false` across the board to win the time back —
    // module mocks are per-file here, and a shared registry across files is a
    // different bug. Only the `lib` and `guards` projects below share a worker,
    // and src/test/projects.ts keeps every file that mocks a module out of both.
    pool: "forks",
    // The sequencer is a root-only option: Vitest hands it every project's
    // files at once, so `--shard` deals the whole run across all projects.
    // `--shard=i/n` (CI's four unit shards) deals files by cost, not by count:
    // a db-backed file costs a PGlite hydration per test and a pure one costs
    // almost nothing, and an equal-count deal left the slowest shard a minute
    // and a half behind the fastest. The cost is each file's recorded CI
    // duration from `scripts/test-durations.json` when it has one, and a
    // source estimate otherwise. See src/test/shard-sequencer.ts.
    sequence: { sequencer: CostWeightedSequencer },
    // `vitest related` (the pre-push gate's step) selects tests by walking the
    // *import* graph, and the Drizzle migrations are never imported — they are
    // read off disk at runtime by `migrate(db, { migrationsFolder: "drizzle" })`.
    // A migration change therefore selected zero tests while silently changing
    // the schema every db-backed test runs against. Listing it here makes any
    // `drizzle/` edit rerun the whole suite. Setting this option *replaces*
    // Vitest's defaults rather than extending them, so the first three entries
    // restate those defaults verbatim and must stay.
    forceRerunTriggers: [
      "**/package.json/**",
      "**/vitest.config.*/**",
      "**/vite.config.*/**",
      "**/drizzle/**",
    ],
    // Freezes `nowDate()` (src/lib/time/clock.ts) for test-worker processes; see
    // src/test/frozen-clock.ts for why global-setup.ts also sets this
    // directly rather than relying on this config alone.
    env: {
      DATABASE_URL: "",
      DATABASE_URL_UNPOOLED: "",
      // A test that reaches the real `getDb()` (a server action called end to
      // end) gets a private in-memory database, migrated and seeded like the dev
      // one. Unset, it opened `.pglite` — the developer's own dev database — and
      // went red while `pnpm dev` held it (issue #2101). Tests that build their
      // own database through src/test/db.ts never read this.
      PGLITE_DATA_DIR: "memory",
      // Set-but-empty is this repo's "off" switch (src/lib/platform/configured.ts), and
      // the DSN needs one now that it is compiled in rather than supplied by
      // the environment: `register()` is called directly by
      // instrumentation.test.ts, so without this the unit suite initializes
      // real Sentry and reports its own deliberate failures to the production
      // project. `pnpm e2e:build` switches it off the same way.
      NEXT_PUBLIC_SENTRY_DSN: "",
      // A throwaway sealing key, so the suite runs the path a deployment runs.
      // Without one `secretKeyFromEnvironment()` reports "unset" and every
      // sealing caller degrades — waiver links would go back to being reissued
      // on every send, and the tests would be proving the fallback rather than
      // the behaviour. Not a secret: it seals nothing outside a test database,
      // and production derives its own from the stack seed.
      SECRET_ENCRYPTION_KEY: "ZGl2ZWRheS10ZXN0LW9ubHktc2VhbGluZy1rZXktMDE=",
      // Same reasoning as the sealing key: `isManagedStorageUrl` now derives
      // "one of ours" from the configured bucket rather than from a hostname
      // suffix, so without a bucket name the suite would prove the
      // no-storage-configured fallback instead of the behaviour. No
      // credentials, so nothing here can reach a real bucket.
      MEDIA_BUCKET_NAME: "diveday-media",
      MEDIA_AWS_REGION: "us-east-1",
      DIVEDAY_CLOCK: TEST_FROZEN_CLOCK,
      TZ: "UTC",
    },
    // Each project inherits everything above (`extends: true`) and changes only
    // what its files differ in. `pnpm test <file>`, `vitest related` and
    // `--shard` still see one run across all of them; `--project <name>` (the
    // `test:lib` / `test:db` / `test:ui` scripts) runs one.
    projects: [
      {
        extends: true,
        test: {
          name: "db",
          include: only(groups.db),
          // Builds the shared PGlite template snapshot the db tests hydrate
          // from. Here rather than at the root so it runs only when a db file
          // is in the run: `pnpm test:lib` and a focused component test no
          // longer wait for it.
          globalSetup: ["./src/test/global-setup.ts"],
        },
      },
      // The db files that touch no process-wide state share a fork and its
      // module cache (`isolate: false`); each test still gets its own PGlite.
      // Selected by src/test/projects.ts (`WORKER_STATE`); a one-week trial,
      // issue #4416.
      {
        extends: true,
        test: {
          name: "dbShared",
          include: only(groups.dbShared),
          isolate: false,
          globalSetup: ["./src/test/global-setup.ts"],
        },
      },
      // `vmForks`, not the root's `forks`: a fresh fork per file paid a jsdom
      // boot per file, which was 47% of this project's time (305 s of 338
      // files locally, 2026-10-12). A VM pool keeps one process per worker and
      // gives each file a new VM context — its own module registry, so a
      // file's `vi.mock` still dies with the file — and set the project at
      // 99 s with every test passing. The PGlite reasoning above does not
      // reach here: no `ui` file hydrates a database (those are `db`), and
      // this is still one process per worker, not threads. The one
      // difference a test can see — a VM context has no web streams — is
      // filled in by src/test/setup.ts.
      {
        extends: true,
        test: { name: "ui", include: only(groups.ui), environment: "jsdom", pool: "vmForks" },
      },
      // Pure files share a worker: no fork and no re-import of the same modules
      // per file. Proven safe by running the project twice shuffled
      // (`pnpm test:lib --sequence.shuffle`); a file that leaks state belongs
      // in `node` (src/test/projects.ts says how one gets there).
      { extends: true, test: { name: "lib", include: only(groups.lib), isolate: false } },
      { extends: true, test: { name: "guards", include: only(groups.guards), isolate: false } },
      { extends: true, test: { name: "scripts", include: only(groups.scripts) } },
      { extends: true, test: { name: "node", include: only(groups.node) } },
    ],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "src"),
      "server-only": path.resolve(
        __dirname,
        "node_modules/next/dist/compiled/server-only/empty.js",
      ),
    },
  },
});
