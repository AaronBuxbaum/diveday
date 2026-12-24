import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { openLocalDb } from "@/db/client";
import { nowMs } from "@/lib/time/clock";
import {
  E2E_DB_SNAPSHOT_DATABASE,
  E2E_DB_SNAPSHOT_PLAN,
  e2eDbSnapshot,
  e2eDbSnapshotTakenAt,
} from "./e2e-snapshot";

const dirs: string[] = [];

function snapshotDir(files: { database?: Uint8Array | string; plan?: string }): string {
  const dir = mkdtempSync(path.join(tmpdir(), "diveday-e2e-snapshot-"));
  dirs.push(dir);
  if (files.database !== undefined) {
    writeFileSync(path.join(dir, E2E_DB_SNAPSHOT_DATABASE), files.database);
  }
  if (files.plan !== undefined) writeFileSync(path.join(dir, E2E_DB_SNAPSHOT_PLAN), files.plan);
  return dir;
}

function harness(dir: string, over: Record<string, string> = {}) {
  return {
    DIVEDAY_E2E: "1",
    PGLITE_DATA_DIR: "memory",
    DATABASE_URL: "",
    DIVEDAY_E2E_DB_SNAPSHOT: dir,
    ...over,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the e2e database snapshot", () => {
  it("is read only by the e2e harness on an in-memory database with no DATABASE_URL", () => {
    const dir = snapshotDir({ database: "tar", plan: JSON.stringify({ clockMs: 7 }) });
    expect(e2eDbSnapshot(harness(dir))).toEqual({
      database: path.join(dir, E2E_DB_SNAPSHOT_DATABASE),
      clockMs: 7,
      plan: { clockMs: 7 },
    });
    expect(e2eDbSnapshot(harness(dir, { DATABASE_URL: "postgres://prod" }))).toBeNull();
    expect(e2eDbSnapshot(harness(dir, { DIVEDAY_E2E: "" }))).toBeNull();
    expect(e2eDbSnapshot(harness(dir, { PGLITE_DATA_DIR: ".pglite" }))).toBeNull();
    expect(e2eDbSnapshot(harness(""))).toBeNull();
  });

  it("is absent, not broken, when the build left no database", () => {
    expect(e2eDbSnapshot(harness(snapshotDir({})))).toBeNull();
    expect(e2eDbSnapshot(harness(path.join(tmpdir(), "diveday-no-such-snapshot")))).toBeNull();
  });

  it("refuses a database whose plan is missing or names no clock", () => {
    expect(() => e2eDbSnapshot(harness(snapshotDir({ database: "tar" })))).toThrow(/plan\.json/);
    expect(() => e2eDbSnapshot(harness(snapshotDir({ database: "tar", plan: "{}" })))).toThrow(
      /names no clock/,
    );
  });

  it("is passed over by a server running at another instant", () => {
    const dir = snapshotDir({ database: "tar", plan: JSON.stringify({ clockMs: 7 }) });
    expect(e2eDbSnapshotTakenAt(7, harness(dir))?.clockMs).toBe(7);
    expect(e2eDbSnapshotTakenAt(8, harness(dir))).toBeNull();
  });
});

describe("openLocalDb with an e2e database snapshot", () => {
  function stubHarness(dir: string) {
    for (const [key, value] of Object.entries(harness(dir))) vi.stubEnv(key, value);
    vi.stubEnv("DIVEDAY_CLOCK", "2026-07-21T13:30:00.000Z");
  }

  const neverMigrate = async () => {
    throw new Error("migrated instead of hydrating");
  };

  it("hydrates from the snapshot without migrating or seeding", async () => {
    const source = new PGlite({ extensions: { pg_trgm, btree_gist, unaccent } });
    await source.exec("create table shops (name text); insert into shops values ('from the dump')");
    const dump = await source.dumpDataDir("none");
    await source.close();
    stubHarness("");
    const dir = snapshotDir({
      database: new Uint8Array(await dump.arrayBuffer()),
      plan: JSON.stringify({ clockMs: nowMs() }),
    });
    stubHarness(dir);

    const db = await openLocalDb("memory", { runMigrate: neverMigrate });
    const named = await db.execute<{ name: string }>(sql`select name from shops`);
    expect(named.rows).toEqual([{ name: "from the dump" }]);
    if ("close" in db.$client) await db.$client.close();
  });

  it("fails loudly on a snapshot that does not load, never falling back to a seed", async () => {
    stubHarness("");
    const dir = snapshotDir({ database: "not a tar", plan: JSON.stringify({ clockMs: nowMs() }) });
    stubHarness(dir);
    let migrated = false;
    await expect(
      openLocalDb("memory", {
        runMigrate: async () => {
          migrated = true;
          throw new Error("stop before the seed");
        },
      }),
    ).rejects.toThrow(/snapshot .*db\.tar did not load/);
    expect(migrated).toBe(false);
  });

  it("migrates as before when the snapshot is missing or the process is not the harness", async () => {
    stubHarness(snapshotDir({}));
    await expect(openLocalDb("memory", { runMigrate: neverMigrate })).rejects.toThrow(
      "migrated instead of hydrating",
    );
    const dir = snapshotDir({ database: "not a tar", plan: JSON.stringify({ clockMs: nowMs() }) });
    stubHarness(dir);
    vi.stubEnv("DATABASE_URL", "postgres://prod");
    await expect(openLocalDb("memory", { runMigrate: neverMigrate })).rejects.toThrow(
      "migrated instead of hydrating",
    );
  });
});
