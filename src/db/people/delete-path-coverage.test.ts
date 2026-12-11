import { eq, getTableName, sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type { AppDb, DbExecutor } from "@/db/client";
import * as schema from "@/db/schema";
import {
  accountSessions,
  mediaDeletionAttempts,
  offlineReviewRefusals,
  peopleWithRemoved,
  shops,
  userAccounts,
} from "@/db/schema";
import {
  clearDemoSchedule,
  createDemoShop,
  deleteDemoShopCascade,
  resetDemoSchedule,
} from "@/db/seed";
import { RESET_KEEPS, RESET_PERSON_SCOPED } from "@/db/seed/reset-keeps";
import { capturedDemoResetPlan, resetDemoFromSnapshot } from "@/features/demo/demo-reset-snapshot";
import { seededTestDb } from "@/test/db";
import { PERSON_COLUMNS } from "./person-columns";

/**
 * The guard on the two demo deletes — `resetDemoSchedule` and
 * `deleteDemoShopCascade` — which both run the order `deleteShopRows`
 * (src/db/seed/shop-rows.ts) derives from the schema's foreign keys.
 *
 * This closes the class rather than patching instances. Every table carrying a
 * `shop_id` must either be deleted by a path, or carry a written reason
 * in `src/db/seed/reset-keeps.ts` for why the reset leaves it — the same "decide it or fail" ratchet
 * `src/db/export/index.test.ts` applies to the export bundle. Adding a table without
 * deciding its fate fails, and the failure names the table.
 *
 * **It records what the code actually did**, not what a grep found: each path
 * runs against a real seeded shop through a recorder that notes every
 * `db.delete(table)`. A delete moved into a helper still counts; a delete
 * inside a branch that never runs does not, which is the honest answer.
 *
 * **Scope is the foreign-key graph, not the `shop_id` column.** It used to be
 * the column, and that left the tables reached through a parent's id list —
 * `user_accounts`, `person_roles`, `trip_assignments` —
 * invisible to the guard whose whole job is finding tables nobody deletes.
 * `auth_provider_accounts` is what made the cost visible: it reaches a shop
 * only as `user_account_id` -> `person_id` -> `shop_id`, so it sat with no
 * delete path in either ordering from the day it was added, and neither guard
 * could say so. The sweep now starts at the `shop_id` carriers
 * and follows foreign keys outward, which catches that table and any sibling
 * added the same way.
 *
 * **What the closure cannot reach is written down rather than left silent.**
 * It follows declared foreign keys, so a table that names a tenant as *text* —
 * a denormalized slug, a polymorphic subject id, an email — is outside it no
 * matter how many hops it runs. `UNSCOPED_REASONS` below is the complement,
 * asserted exactly: every table the closure does not reach must carry a
 * written reason, so the next table of that shape is a failure here rather
 * than a silence. `auth_verifications` is the live example — better-auth's
 * `verification` model has no foreign key at all, and both paths sweep it by
 * `identifier` instead.
 *
 * One limit, stated rather than papered over: this proves a table is *named*,
 * not that it is named in the right *order*. Ordering is what the FK violations
 * in `reap-demos.test.ts` prove, and both guards are needed: this one says "you
 * did not forget", that one says "you did not put it in the wrong place".
 */

/**
 * Every table that belongs to a shop: the ones carrying a `shop_id` column or
 * a person column the registry (`./person-columns`) names, plus every table
 * that reaches one of those through a foreign key, however many hops it takes. `auth_provider_accounts` -> `user_accounts` -> `people`
 * is three tables and one shop.
 *
 * The closure is run to a fixed point rather than one hop deep, because the
 * chain length is an accident of how a table was modelled and a guard that
 * stopped at one hop would be a guard with a boundary nobody can remember. It
 * adds nine tables to the eleven-dozen the column alone finds, and leaves
 * standing only what genuinely belongs to nobody: better-auth's
 * `auth_verifications`, the two `global_dive_site*` catalogue tables, and the
 * two provider ledgers (`notification_rate_limit_state`,
 * `stripe_webhook_events`) that `RESET_KEEPS` already names in prose.
 */
function shopScopedTableNames(): string[] {
  const tables = new Map<string, { hasShopId: boolean; references: string[] }>();
  for (const value of Object.values(schema)) {
    // `getTableConfig` throws on everything in the schema that is not a table —
    // the enums and the views — which is how they are skipped.
    let config: ReturnType<typeof getTableConfig>;
    try {
      config = getTableConfig(value as Parameters<typeof getTableConfig>[0]);
    } catch {
      continue;
    }
    tables.set(getTableName(value as Parameters<typeof getTableName>[0]), {
      hasShopId: config.columns.some((column) => column.name === "shop_id"),
      references: config.foreignKeys.map((key) => getTableName(key.reference().foreignTable)),
    });
  }
  // `shops` is a root beside the `shop_id` carriers: it has no such column of
  // its own, and leaving it out made both paths' answers about the shop row
  // unassertable — `RESET_KEEPS`'s "the shop itself survives" entry was inert
  // prose rather than a claim this file checks.
  //
  // So is every table the person-column registry names. A person belongs to a
  // shop, so a row naming one belongs to it too, whether or not its column
  // declares the foreign key: the registry holds a `person_id` without
  // `.references(...)` as firmly as one with it (`person-columns.test.ts`), and
  // the declared graph alone would leave that table for `UNSCOPED_REASONS` to
  // excuse in prose (the reap slice).
  const personTables = personColumnTables();
  const scoped = new Set(
    [...tables]
      .filter(([name, table]) => table.hasShopId || name === "shops" || personTables.has(name))
      .map(([name]) => name),
  );

  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, table] of tables) {
      if (scoped.has(name)) continue;
      if (!table.references.some((target) => scoped.has(target))) continue;
      scoped.add(name);
      grew = true;
    }
  }
  return [...scoped];
}

/** Every table that has a column the person-column registry names. */
function personColumnTables(): Set<string> {
  return new Set(PERSON_COLUMNS.map((row) => row.table));
}

/** Every table in the schema, by name. */
function allTableNames(): string[] {
  const names: string[] = [];
  for (const value of Object.values(schema)) {
    try {
      getTableConfig(value as Parameters<typeof getTableConfig>[0]);
    } catch {
      continue;
    }
    names.push(getTableName(value as Parameters<typeof getTableName>[0]));
  }
  return names;
}

/**
 * The complement of the closure: every table neither a foreign key nor the
 * person-column registry connects to a shop, and why that is the right answer
 * for it. A table that names a person by a `person_id` is in the closure through
 * the registry, so it cannot be excused here. Adding a table that belongs to a
 * person or a shop but names them as other *text* (an address, a slug) fails
 * here, which is the only place it can fail — see the note above.
 */
const UNSCOPED_REASONS: Record<string, string> = {
  retention_prune_state:
    "global scheduler cursor holding only a table code, with no shop or person key",
  auth_verifications:
    "better-auth's `verification` model: no foreign key, names its person as text in `identifier`. Both paths sweep it by that column, and so does the erasure (src/features/records/anonymize/) — a pending row holds an address and a live token",
  global_dive_sites: "DiveDay’s own catalog of sites, shared by every shop and owned by none",
  global_dive_site_versions: "the catalog's own history, beside the table above",
  notification_rate_limit_state:
    "provider coordination keyed by ceiling and period, holding no person",
  rate_limit_buckets: "abuse-control counters keyed by a hash, holding no person or shop",
  stripe_webhook_events:
    "the platform's delivery ledger, pruned by retention; it carries no payload",
  claude_demo_spend:
    "what every minted demo together spent on Claude, one row a month; it must outlive a deleted demo or the shared allowance refills",
  setup_requests:
    "a shop asking DiveDay to be set up, before any shop exists — the platform's lead list, not a tenant's (ADR 20261007-setup-request-form)",
  group_lists:
    "a trip leader's group list for a trip on anyone's boat; it names no shop, and retention deletes it a month after the trip",
  group_list_divers: "the divers on a group list, which name no shop and go with their list",
  demo_entries:
    "a count of demo entries by funnel tag, deliberately unkeyed from the minted shop so the reaper does not erase the count; pruned by retention",
  demo_previews:
    "a prospect's preview link and its opens, keyed to the minted shop by slug so the reaper does not erase who looked; pruned by retention (ADR 20261116-demo-previews)",
  sms_opt_outs:
    "the texting number's STOP list, one for the platform because every shop texts from one number; a shop's delete must not resume texting a diver who said stop",
};

/**
 * Run `work` with a db that records every table it deletes from, and otherwise
 * behaves exactly like the real one — the deletes still execute, so a path that
 * would FK-violate still does.
 */
async function recordDeletedTables(
  db: AppDb,
  work: (recorder: DbExecutor) => Promise<void>,
): Promise<Set<string>> {
  const deleted = new Set<string>();
  const wrap = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(inner, property, receiver) {
        if (property === "delete") {
          return (table: Parameters<AppDb["delete"]>[0]) => {
            deleted.add(getTableName(table));
            return (inner as AppDb).delete(table);
          };
        }
        if (property === "transaction") {
          return (callback: (tx: object) => Promise<unknown>, ...rest: unknown[]) =>
            (inner as AppDb).transaction(
              ((tx: object) => callback(wrap(tx))) as never,
              ...(rest as []),
            );
        }
        const value = Reflect.get(inner, property, receiver);
        return typeof value === "function" ? value.bind(inner) : value;
      },
    });
  await work(wrap(db) as DbExecutor);
  return deleted;
}

describe("shop-scoped delete-path coverage", () => {
  it("enumerates enough tables to be worth asserting on", () => {
    expect(shopScopedTableNames().length).toBeGreaterThan(30);
  });

  it("has a written reason for every table the foreign-key closure cannot reach", () => {
    const scoped = new Set(shopScopedTableNames());
    expect(
      allTableNames()
        .filter((name) => !scoped.has(name))
        .sort(),
    ).toEqual(Object.keys(UNSCOPED_REASONS).sort());
  });

  it("excuses no table the person-column registry names", () => {
    const personTables = personColumnTables();
    expect(personTables.size).toBeGreaterThan(30);
    expect(Object.keys(UNSCOPED_REASONS).filter((name) => personTables.has(name))).toEqual([]);
    const scoped = new Set(shopScopedTableNames());
    expect([...personTables].filter((name) => !scoped.has(name))).toEqual([]);
  });

  it("deletes or deliberately keeps every shop-scoped table in resetDemoSchedule", async () => {
    const db = await seededTestDb();
    const [shop] = await db.select().from(shops).where(eq(shops.slug, "blue-mantis")).limit(1);
    if (!shop) throw new Error("test setup: the canonical demo shop is missing");
    const [purgedPerson] = await db
      .insert(peopleWithRemoved)
      .values({
        shopId: shop.id,
        fullName: "Delete Path Session",
        email: "delete-path-session@example.com",
      })
      .returning({ id: peopleWithRemoved.id });
    if (!purgedPerson) throw new Error("test setup: expected a non-staff demo person");
    const [purgedAccount] = await db
      .insert(userAccounts)
      .values({
        personId: purgedPerson.id,
        email: "delete-path-session@example.com",
        hashedPassword: "x",
        status: "active",
      })
      .returning({ id: userAccounts.id });
    if (!purgedAccount) throw new Error("test setup: expected a purged account");
    await db.insert(accountSessions).values({
      userAccountId: purgedAccount.id,
      personId: purgedPerson.id,
      shopId: shop.id,
      shopSlug: shop.slug,
      roles: [],
      name: "Delete path session",
      token: "delete-path-session",
      expiresAt: new Date("2099-01-01T00:00:00.000Z"),
    });
    const deleted = await recordDeletedTables(db, (recorder) =>
      resetDemoSchedule(recorder, shop.id, "lean"),
    );
    const undecided = shopScopedTableNames().filter(
      (name) => !deleted.has(name) && !(name in RESET_KEEPS),
    );
    expect(undecided).toEqual([]);
    // A keep-reason that names a table the path *does* delete is a stale claim
    // about the code, so it fails too…
    expect(Object.keys(RESET_KEEPS).filter((name) => deleted.has(name))).toEqual([]);
    // …and so is a person-scoped claim about a delete that is no longer there.
    expect(Object.keys(RESET_PERSON_SCOPED).filter((name) => !deleted.has(name))).toEqual([]);
  });

  it("deletes or deliberately keeps every shop-scoped table in deleteDemoShopCascade", async () => {
    const db = await seededTestDb();
    const { slug } = await createDemoShop(db);
    const [shop] = await db.select().from(shops).where(eq(shops.slug, slug)).limit(1);
    if (!shop) throw new Error("test setup: the minted demo shop is missing");
    const deleted = await recordDeletedTables(db, (recorder) =>
      deleteDemoShopCascade(recorder, shop.id),
    );
    expect(shopScopedTableNames().filter((name) => !deleted.has(name))).toEqual([]);
  });
});

/** Tables `RESET_KEEPS` names because a cascade from a reset-owned parent clears them. */
const RESET_CASCADES = Object.entries(RESET_KEEPS)
  .filter(([, why]) => why.startsWith("ON DELETE CASCADE"))
  .map(([name]) => name);

/** Rolls the probe's transaction back. */
const PROBE = Symbol("delete-path-coverage:probe");

/**
 * **The e2e reset replays a copy, and the copy is held to the same list.**
 *
 * The fleet's `/api/test/reset` runs `clearDemoSchedule` and then writes the
 * rows the re-seed would from a shadow taken on the server's first reset
 * (`src/features/demo/demo-reset-snapshot.ts`). The shadow is found by difference rather
 * than listed, so these hold it to the delete path above from both sides: it
 * writes only tables the reset deletes from (or that a cascade from one
 * clears), and every table the clear half empties of seeded rows is in it. A
 * table the shadow missed would be a table every replay leaves empty; one it
 * wrote outside the list would be a table no reset owns.
 */
describe("the e2e reset's snapshot covers what the reset deletes", () => {
  it("replays every table the clear half empties, and nothing it keeps", async () => {
    const db = await seededTestDb({ history: true });
    const [shop] = await db.select().from(shops).where(eq(shops.slug, "blue-mantis")).limit(1);
    if (!shop) throw new Error("test setup: the canonical demo shop is missing");
    expect((await resetDemoFromSnapshot(db, shop.id)).mode).toBe("captured");
    const plan = capturedDemoResetPlan(db);
    if (!plan) throw new Error("expected the capture to have produced a plan");
    const replayed = plan.inserts.map((step) => step.table).sort();

    // Which tables the clear half takes seeded rows out of, read off a clear
    // that is rolled back, and which tables it deletes from at all.
    const names = shopScopedTableNames();
    const emptied: string[] = [];
    let deleted = new Set<string>();
    await db
      .transaction(async (tx) => {
        const before = await rowCounts(tx, names);
        deleted = await recordDeletedTables(tx as unknown as AppDb, (recorder) =>
          clearDemoSchedule(recorder, shop.id).then(() => undefined),
        );
        const after = await rowCounts(tx, names);
        for (const name of names) {
          if ((after.get(name) ?? 0) < (before.get(name) ?? 0)) emptied.push(name);
        }
        throw PROBE;
      })
      .catch((error: unknown) => {
        if (error !== PROBE) throw error;
      });

    expect(replayed.length).toBeGreaterThan(30);
    expect(replayed).toEqual(emptied.sort());
    expect(replayed.filter((name) => !deleted.has(name) && !RESET_CASCADES.includes(name))).toEqual(
      [],
    );
    // A kept row the re-seed changes is written back column by column; it must
    // be a table the reset keeps or deletes from, never one outside the shop.
    expect(plan.updates.map((step) => step.table).filter((name) => !names.includes(name))).toEqual(
      [],
    );
  }, 60_000);
});

async function rowCounts(db: DbExecutor, tables: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const table of tables) {
    const result = (await db.execute(
      sql`select count(*)::int as n from ${sql.identifier(table)}`,
    )) as unknown as { rows: { n: number }[] };
    counts.set(table, Number(result.rows[0]?.n ?? 0));
  }
  return counts;
}

/**
 * **The reset has to restore what Today reads, not only the schedule.**
 *
 * `media_deletion_attempts` used to be a deliberate `RESET_KEEPS` entry —
 * "internal reconciliation ledger, not schedule data", which is true and was
 * not the whole story. the media-deletion read (`src/db/platform/unfinished.ts`) feeds Today an
 * `urgency: "now"` row, so a stale attempt written by one test (which is what
 * a fact on `/api/test/shop` exists to do) left a "Recap photo" cleanup
 * card on Today for whichever spec Playwright's sharding ran next in that
 * worker. It surfaced as three visual captures — `close-out`,
 * `nav-more-menu`, `nav-more-sheet` — reporting as changed on a pull request
 * that had touched none of them, with the leaked row visible in the diff.
 *
 * The seed writes none of these, so clearing them restores exactly the seeded
 * state and loses nothing.
 */
describe("the reset and the trouble states", () => {
  it("keeps a refusal through a schedule reset and removes it with its shop", async () => {
    const db = await seededTestDb();
    const { slug } = await createDemoShop(db, { shape: "lean" });
    const [shop] = await db.select().from(shops).where(eq(shops.slug, slug));
    if (!shop) throw new Error("expected the demo shop");
    const clientEventId = crypto.randomUUID();
    await db.insert(offlineReviewRefusals).values({ shopId: shop.id, clientEventId });
    await resetDemoSchedule(db, shop.id, "lean");
    expect(
      await db
        .select()
        .from(offlineReviewRefusals)
        .where(eq(offlineReviewRefusals.shopId, shop.id)),
    ).toHaveLength(1);
    await deleteDemoShopCascade(db, shop.id);
    expect(
      await db
        .select()
        .from(offlineReviewRefusals)
        .where(eq(offlineReviewRefusals.shopId, shop.id)),
    ).toHaveLength(0);
  });

  it("clears a stale media deletion, so it cannot leak into the next spec", async () => {
    const db = await seededTestDb();
    const [shop] = await db.select().from(shops).limit(1);
    if (!shop) throw new Error("expected the seeded shop");
    await db.insert(mediaDeletionAttempts).values({
      shopId: shop.id,
      kind: "recap_photo",
      url: "https://example.invalid/recap/leaked.jpg",
    });
    expect(
      await db
        .select()
        .from(mediaDeletionAttempts)
        .where(eq(mediaDeletionAttempts.shopId, shop.id)),
    ).toHaveLength(1);

    await resetDemoSchedule(db, shop.id, "lean");

    expect(
      await db
        .select()
        .from(mediaDeletionAttempts)
        .where(eq(mediaDeletionAttempts.shopId, shop.id)),
    ).toHaveLength(0);
  });
});
