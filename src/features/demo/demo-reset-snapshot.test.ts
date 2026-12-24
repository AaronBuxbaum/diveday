import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { E2E_DB_SNAPSHOT_DATABASE, E2E_DB_SNAPSHOT_PLAN } from "@/db/platform/e2e-snapshot";
import {
  boats,
  bookings,
  internalNotes,
  peopleWithRemoved,
  personRoles,
  shops,
  tripsWithDeleted,
  userAccounts,
} from "@/db/schema/index";
import type * as Seed from "@/db/seed";
import { nowDate } from "@/lib/time/clock";
import { seededShopContext } from "@/test/db";
import { record, text } from "@/test/narrow";
import type * as Snapshot from "./demo-reset-snapshot";

/**
 * The e2e reset replays a copy of the re-seed instead of running it
 * (src/features/demo/demo-reset-snapshot.ts). These hold it to the one promise that makes
 * that safe: **the shop a replay leaves is the shop a real reset leaves.**
 */

type Export = Map<string, string[]>;

async function exportDatabase(db: AppDb): Promise<Export> {
  const tables = (
    await db.execute<{ name: string }>(
      sql`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' order by c.relname`,
    )
  ).rows.map((row) => row.name);
  const out: Export = new Map();
  for (const table of tables) {
    const result = await db.execute<{ row: string }>(
      sql.raw(`select to_jsonb(t)::text as row from public."${table}" t`),
    );
    out.set(table, result.rows.map((r) => r.row).sort());
  }
  return out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/**
 * Values two *real* resets write differently, so no replay can match them
 * either: they are what "with ids normalized" has to cover beyond the ids. A
 * new entry is a new source of non-determinism in the seed, and is worth a line
 * saying so.
 */
const NONDETERMINISTIC: Record<string, string> = {
  "waiver_records.integrity_hash":
    "the seal hashes the record including its own id (src/db/seed/waiver-evidence.ts)",
  "course_form_records.integrity_hash": "the seal hashes the record including its own id",
  // Theo Lindqvist signs two course forms, and which of the two takes the
  // earlier of the two stamps varies between two real resets from the same
  // database; everything else about both records agrees.
  "course_form_records.signed_at": "a diver with two forms gets the two stamps in either order",
  "course_form_records.consented_at": "the same stamp as signed_at",
};

/**
 * An export with every generated identifier replaced by a name for the row it
 * identifies. A row's name is its table plus a hash of its content with every
 * id taken out, so two databases that hold the same rows under different ids
 * name them alike, and a foreign key compares by what it points at.
 */
function normalize(data: Export): Map<string, string[]> {
  const parsed = new Map(
    [...data].map(([table, rows]) => [table, rows.map((row) => record(JSON.parse(row)))]),
  );
  const strip = (table: string, row: Record<string, unknown>) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(row)
          .filter(([column]) => !(`${table}.${column}` in NONDETERMINISTIC) && column !== "seq")
          .map(([column, value]) => [column, JSON.stringify(value ?? null).replace(UUID, "<id>")]),
      ),
    );
  const names = new Map<string, string>();
  for (const [table, rows] of parsed) {
    for (const row of rows) {
      if (typeof row.id !== "string") continue;
      const digest = createHash("sha256").update(strip(table, row)).digest("hex").slice(0, 16);
      names.set(row.id, `${table}#${digest}`);
    }
  }
  // Collection lots use a bigint sequence rather than UUIDs. Name each lot by
  // its contents and economic source, then use that name for reversal links as
  // well. Dropping the numbers outright would hide a reversal aimed at the
  // wrong receipt; retaining them would make two real resets always differ.
  const collectionNames = new Map<number, string>();
  for (const row of parsed.get("collection_entries") ?? []) {
    if (typeof row.id !== "number") continue;
    const contents = Object.fromEntries(
      Object.entries(row).filter(([column]) => column !== "id" && column !== "reverses_entry_id"),
    );
    const stable = JSON.stringify(contents).replace(UUID, (id) => names.get(id) ?? "<id?>");
    const digest = createHash("sha256").update(stable).digest("hex").slice(0, 16);
    collectionNames.set(row.id, `collection_entries#${digest}`);
  }
  return new Map(
    [...parsed].map(([table, rows]) => [
      table,
      rows
        .map((row) =>
          JSON.stringify(
            Object.fromEntries(
              Object.entries(row)
                .filter(([column]) => column !== "seq")
                .map(([column, value]) => [
                  column,
                  `${table}.${column}` in NONDETERMINISTIC
                    ? "<nondeterministic>"
                    : table === "collection_entries" &&
                        (column === "id" || column === "reverses_entry_id") &&
                        typeof value === "number"
                      ? JSON.stringify(collectionNames.get(value) ?? "<entry?>")
                      : JSON.stringify(value ?? null).replace(
                          UUID,
                          (id) => names.get(id) ?? "<id?>",
                        ),
                ]),
            ),
          ),
        )
        .sort(),
    ]),
  );
}

function differingTables(left: Map<string, string[]>, right: Map<string, string[]>): string[] {
  const tables = new Set([...left.keys(), ...right.keys()]);
  return [...tables]
    .filter((table) => JSON.stringify(left.get(table)) !== JSON.stringify(right.get(table)))
    .sort();
}

async function copyRow(
  db: AppDb,
  table: string,
  id: string,
  changes: Record<string, unknown>,
): Promise<string> {
  const result = await db.execute<{ id: string }>(
    sql`insert into ${sql.identifier(table)}
        select (jsonb_populate_record(null::${sql.identifier(table)},
          to_jsonb(t) || ${JSON.stringify(changes)}::jsonb || jsonb_build_object('id', gen_random_uuid()))).*
        from ${sql.identifier(table)} t where t.id = ${id}
        returning id`,
  );
  const [row] = result.rows;
  if (!row) throw new Error(`test setup: no ${table} row ${id} to copy`);
  return row.id;
}

/** Drives the demo shop the way a spec does; given a name, it renames every boat, a kept row a reset must leave. */
async function mutate(db: AppDb, shopId: string, boatName?: string): Promise<void> {
  const [trip] = await db
    .select()
    .from(tripsWithDeleted)
    .where(eq(tripsWithDeleted.shopId, shopId))
    .limit(1);
  const [booking] = await db.select().from(bookings).where(eq(bookings.shopId, shopId)).limit(1);
  if (!trip || !booking) throw new Error("test setup: the seeded schedule is empty");
  const newTrip = await copyRow(db, "trips", trip.id, { title: "A departure a spec added" });
  await copyRow(db, "bookings", booking.id, { trip_id: newTrip });
  await db
    .update(bookings)
    .set({ status: "cancelled" })
    .where(and(eq(bookings.shopId, shopId), eq(bookings.id, booking.id)));
  const [other] = await db
    .select({ id: tripsWithDeleted.id })
    .from(tripsWithDeleted)
    .where(and(eq(tripsWithDeleted.shopId, shopId), sql`${tripsWithDeleted.id} <> ${trip.id}`))
    .limit(1);
  if (other)
    await db
      .update(tripsWithDeleted)
      .set({ deletedAt: nowDate() })
      .where(eq(tripsWithDeleted.id, other.id));
  const [walkUp] = await db
    .insert(peopleWithRemoved)
    .values({ shopId, fullName: "Walk Up", email: "walk-up@example.com" })
    .returning({ id: peopleWithRemoved.id });
  if (!walkUp) throw new Error("test setup: no walk-up");
  await db.insert(personRoles).values({ personId: walkUp.id, role: "diver" });
  await db.insert(userAccounts).values({
    personId: walkUp.id,
    email: "walk-up@example.com",
    hashedPassword: "x",
    status: "active",
  });
  await db.insert(internalNotes).values({
    shopId,
    personId: walkUp.id,
    body: "Prefers the morning boat",
    createdByPersonId: walkUp.id,
  });
  await db.execute(
    sql`update waiver_records set signed_name = 'Someone Else' where id = (select id from waiver_records where shop_id = ${shopId} limit 1)`,
  );
  const order = await db.execute<{ id: string }>(
    sql`select id from orders where shop_id = ${shopId} and stripe_invoice_id is null limit 1`,
  );
  if (order.rows[0]) await copyRow(db, "orders", order.rows[0].id, {});
  if (boatName) await db.update(boats).set({ name: boatName }).where(eq(boats.shopId, shopId));
}

/**
 * A fresh module registry restarts the re-seed's `nextCreatedAt` counter, which otherwise never
 * goes back to zero, so each side of a comparison is a process's first reset.
 */
async function freshModules(): Promise<{ snapshot: typeof Snapshot; seed: typeof Seed }> {
  vi.resetModules();
  return {
    snapshot: await import("./demo-reset-snapshot"),
    seed: await import("@/db/seed"),
  };
}

describe("the e2e demo reset's snapshot", () => {
  it("normalizes collection sequence numbers while preserving reversal targets", () => {
    const rows = (first: number, second: number, reversal: number, target: number): Export =>
      new Map([
        [
          "collection_entries",
          [
            JSON.stringify({
              id: first,
              source_type: "order",
              amount_cents: 100,
              reverses_entry_id: null,
            }),
            JSON.stringify({
              id: second,
              source_type: "order",
              amount_cents: 200,
              reverses_entry_id: null,
            }),
            JSON.stringify({
              id: reversal,
              source_type: "order",
              amount_cents: -50,
              reverses_entry_id: target,
            }),
          ],
        ],
      ]);
    const original = normalize(rows(10, 11, 12, 10));
    expect(differingTables(original, normalize(rows(40, 41, 42, 40)))).toEqual([]);
    expect(differingTables(original, normalize(rows(40, 41, 42, 41)))).toEqual([
      "collection_entries",
    ]);
  });

  it("leaves exactly the shop a real reset leaves, however a spec drove it", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const { resetDemoFromSnapshot } = (await freshModules()).snapshot;
    const fleet = await db
      .select({ id: boats.id, name: boats.name })
      .from(boats)
      .where(eq(boats.shopId, shop.id));

    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");
    const captured = await exportDatabase(db);

    // A replay restores that state *literally* — same ids, same rows — except
    // the kept boat name a spec changed, which a reset keeps.
    await mutate(db, shop.id, "Renamed By A Spec");
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("snapshot");
    const replayed = await exportDatabase(db);
    expect(differingTables(captured, replayed)).toEqual(["boats"]);
    expect(
      (await db.select({ name: boats.name }).from(boats).where(eq(boats.shopId, shop.id))).every(
        (boat) => boat.name === "Renamed By A Spec",
      ),
    ).toBe(true);

    // The re-seed hands out seats in heap order, so two real resets agree only from the same starting heap.
    // The boats get their names back first: the re-seed reads them.
    for (const boat of fleet) {
      await db.update(boats).set({ name: boat.name }).where(eq(boats.id, boat.id));
    }
    await mutate(db, shop.id);
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("snapshot");
    const again = normalize(await exportDatabase(db));
    const reference = await seededShopContext({ history: true });
    const { resetDemoSchedule } = (await freshModules()).seed;
    await resetDemoSchedule(reference.db, reference.shop.id, "history");
    const fresh = normalize(await exportDatabase(reference.db));
    const ledgerFresh = fresh.get("collection_entries") ?? [];
    const ledgerReplay = again.get("collection_entries") ?? [];
    const missing = ledgerFresh.filter((row) => !ledgerReplay.includes(row)).slice(0, 2);
    const extra = ledgerReplay.filter((row) => !ledgerFresh.includes(row)).slice(0, 2);
    expect({ missing, extra }).toEqual({ missing: [], extra: [] });
    expect(differingTables(fresh, again)).toEqual([]);
  }, 120_000);

  it("falls back to a real reset and captures again when the shadow no longer fits", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const { resetDemoFromSnapshot, capturedDemoResetPlan } = (await freshModules()).snapshot;
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");
    // A shadow the replay can no longer use: it rolls back whole and the reset runs for real.
    const plan = capturedDemoResetPlan(db);
    expect(plan?.inserts.length).toBeGreaterThan(0);
    await db.execute(sql`drop table ${sql.raw(plan?.inserts[0]?.shadow ?? "missing")}`);
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("snapshot");
  }, 120_000);

  it("replays a plan the build saved, and re-seeds when it is for another shop or instant", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const build = (await freshModules()).snapshot;
    expect((await build.resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");
    const plan = build.capturedDemoResetPlan(db);
    const serialized = build.serializeDemoResetPlan(plan ?? expect.fail("no plan captured"));
    const saved = record(JSON.parse(serialized));
    expect(build.parseDemoResetPlan(saved)).toEqual(plan);
    expect(() => build.parseDemoResetPlan({ ...saved, settles: {} })).toThrow();

    const dir = mkdtempSync(path.join(tmpdir(), "diveday-reset-plan-"));
    try {
      writeFileSync(path.join(dir, E2E_DB_SNAPSHOT_DATABASE), "");
      writeFileSync(path.join(dir, E2E_DB_SNAPSHOT_PLAN), serialized);
      vi.stubEnv("DIVEDAY_E2E", "1");
      vi.stubEnv("PGLITE_DATA_DIR", "memory");
      vi.stubEnv("DATABASE_URL", "");
      vi.stubEnv("DIVEDAY_E2E_DB_SNAPSHOT", dir);
      const server = (await freshModules()).snapshot;
      expect((await server.resetDemoFromSnapshot(db, shop.id)).mode).toBe("snapshot");
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }

    const otherShop = (await freshModules()).snapshot;
    otherShop.adoptDemoResetPlan(db, { ...saved, shopId: randomUUID() });
    expect((await otherShop.resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");

    const otherInstant = (await freshModules()).snapshot;
    otherInstant.adoptDemoResetPlan(db, { ...saved, clockMs: Number(saved.clockMs) - 1 });
    expect((await otherInstant.resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");
    expect((await otherInstant.resetDemoFromSnapshot(db, shop.id)).mode).toBe("snapshot");
  }, 120_000);

  it("does what each foreign key's trigger would have, and refuses where it would have", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const { resetDemoFromSnapshot } = (await freshModules()).snapshot;
    // Three tables nothing in the clear half deletes from, one per kind of key,
    // made before the capture so it reads their keys.
    await db.execute(sql`create table public.probe_cascade (
      id serial primary key, trip_id uuid references trips(id) on delete cascade)`);
    await db.execute(sql`create table public.probe_null (
      id serial primary key, trip_id uuid references trips(id) on delete set null)`);
    await db.execute(sql`create table public.probe_refuse (
      id serial primary key, booking_id uuid references bookings(id))`);
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");
    const [trip] = await db
      .select({ id: tripsWithDeleted.id })
      .from(tripsWithDeleted)
      .where(eq(tripsWithDeleted.shopId, shop.id));
    if (!trip) throw new Error("test setup: no seeded trip");

    // The replay puts the trip back under the same id; the rows naming it must
    // still have been treated as a real delete treats them.
    await db.execute(sql`insert into probe_cascade (trip_id) values (${trip.id})`);
    await db.execute(sql`insert into probe_null (trip_id) values (${trip.id})`);
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("snapshot");
    const survivors = await db.execute<{ cascaded: number; nulled: number }>(
      sql`select (select count(*) from probe_cascade)::int as cascaded,
                 (select count(*) from probe_null where trip_id is null)::int as nulled`,
    );
    expect(survivors.rows[0]).toEqual({ cascaded: 0, nulled: 1 });

    // A key with no delete action: the replay rolls back and the real reset raises the same 23503.
    const [booking] = await db
      .select({ id: bookings.id })
      .from(bookings)
      .where(eq(bookings.shopId, shop.id));
    if (!booking) throw new Error("test setup: no seeded booking");
    await db.execute(sql`insert into probe_refuse (booking_id) values (${booking.id})`);
    const before = await db.$count(bookings, eq(bookings.shopId, shop.id));
    await expect(resetDemoFromSnapshot(db, shop.id)).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "23503" }),
    });
    // Nothing half-done: the replay rolled back whole.
    expect(await db.$count(bookings, eq(bookings.shopId, shop.id))).toBe(before);
  }, 120_000);

  it("refuses a replay naming a kept row that is gone", async () => {
    const { db, shop } = await seededShopContext({ history: true });
    const { resetDemoFromSnapshot } = (await freshModules()).snapshot;
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");
    // A boat the seeded departures sail on, removed behind the triggers' back,
    // so only the replay's own check can notice the shadow still names it.
    const [trip] = await db
      .select({ boatId: tripsWithDeleted.boatId })
      .from(tripsWithDeleted)
      .where(
        and(eq(tripsWithDeleted.shopId, shop.id), sql`${tripsWithDeleted.boatId} is not null`),
      );
    if (!trip?.boatId) throw new Error("test setup: no seeded departure on a boat");
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.delete(boats).where(eq(boats.id, text(trip.boatId)));
    });
    const outcome = await resetDemoFromSnapshot(db, shop.id).then(
      (reset) => reset.mode,
      () => "a real reset that failed",
    );
    expect(outcome).not.toBe("snapshot");
  }, 120_000);
});

/**
 * The e2e reset deletes the demo the previous test minted with foreign-key
 * triggers off and their checks run by set. The promise is the same as
 * the replay's: the database it leaves is the one the triggered cascade leaves.
 */
describe("the e2e purge of minted demos", () => {
  it("leaves the database exactly as it was before the mint", async () => {
    const { db } = await seededShopContext({ history: true });
    const { snapshot, seed } = await freshModules();
    const before = await exportDatabase(db);
    await db.transaction((tx) => seed.createDemoShop(tx, { brand: true }));
    const purged = await snapshot.purgeMintedDemoShopsWithoutTriggers(db);
    expect(purged.shops).toBe(1);
    expect(purged.deletedFrom).toEqual(expect.arrayContaining(["bookings", "people", "shops"]));
    expect(differingTables(before, await exportDatabase(db))).toEqual([]);
  }, 120_000);

  it("applies cascades and refuses a key the cascade leaves dangling, as the triggers would", async () => {
    const { db } = await seededShopContext();
    const { snapshot, seed } = await freshModules();
    await db.execute(sql`create table public.probe_cascade (
      id serial primary key, trip_id uuid references trips(id) on delete cascade)`);
    await db.execute(sql`create table public.probe_refuse (
      id serial primary key, person_id uuid references people(id))`);
    const minted = async () => {
      const { slug } = await db.transaction((tx) => seed.createDemoShop(tx, { shape: "lean" }));
      const [trip] = await db
        .select({ id: tripsWithDeleted.id, shopId: tripsWithDeleted.shopId })
        .from(tripsWithDeleted)
        .innerJoin(shops, eq(shops.id, tripsWithDeleted.shopId))
        .where(eq(shops.slug, slug));
      if (!trip) throw new Error("test setup: the minted demo has no trip");
      return trip;
    };

    const first = await minted();
    await db.execute(sql`insert into probe_cascade (trip_id) values (${first.id})`);
    expect((await snapshot.purgeMintedDemoShopsWithoutTriggers(db)).shops).toBe(1);
    expect(await db.$count(shops, eq(shops.id, first.shopId))).toBe(0);
    const cascaded = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from probe_cascade`,
    );
    expect(cascaded.rows[0]?.n).toBe(0);

    // A row the cascade does not clear first: the set check refuses and the triggered delete raises 23503.
    const second = await minted();
    const [person] = await db
      .select({ id: peopleWithRemoved.id })
      .from(peopleWithRemoved)
      .where(eq(peopleWithRemoved.shopId, second.shopId));
    if (!person) throw new Error("test setup: the minted demo has no people");
    await db.execute(sql`insert into probe_refuse (person_id) values (${person.id})`);
    await expect(snapshot.purgeMintedDemoShopsWithoutTriggers(db)).rejects.toMatchObject({
      cause: expect.objectContaining({ code: "23503" }),
    });
    expect(await db.$count(shops, eq(shops.id, second.shopId))).toBe(1);
  }, 120_000);

  it("deletes with triggers on when a table it deletes from has a delete trigger of its own", async () => {
    const { db } = await seededShopContext();
    const { snapshot, seed } = await freshModules();
    // Replica mode would skip this trigger, so the purge must not use it here.
    await db.execute(sql`create table public.probe_boat_log (boat_id uuid)`);
    await db.execute(sql`create function public.probe_log_boat() returns trigger language plpgsql
      as $f$ begin insert into public.probe_boat_log values (old.id); return old; end $f$`);
    await db.execute(sql`create trigger probe_log_boat before delete on boats
      for each row execute function public.probe_log_boat()`);
    await db.transaction((tx) => seed.createDemoShop(tx, { shape: "lean" }));
    const purged = await snapshot.purgeMintedDemoShopsWithoutTriggers(db);
    expect(purged).toEqual({ shops: 1, deletedFrom: null });
    const logged = await db.execute<{ n: number }>(
      sql`select count(*)::int as n from probe_boat_log`,
    );
    expect(logged.rows[0]?.n).toBeGreaterThan(0);
  }, 120_000);
});
