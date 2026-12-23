// Builds the database every e2e server starts from, under the servers' own environment.

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { and, eq, sql } from "drizzle-orm";
import { e2eServerEnv } from "../playwright.config";

for (const [key, value] of Object.entries(e2eServerEnv)) {
  if (value !== undefined) process.env[key] = value;
}
process.env.DIVEDAY_E2E_DB_SNAPSHOT = "";

async function build(out: string): Promise<void> {
  const { openLocalDb } = await import("@/db/client");
  const { DEMO_SHOP_SLUG } = await import("@/db/demo/demo-shop");
  const { E2E_DB_SNAPSHOT_DATABASE, E2E_DB_SNAPSHOT_PLAN } = await import(
    "@/db/platform/e2e-snapshot"
  );
  const { shops } = await import("@/db/schema");
  const { capturedDemoResetPlan, resetDemoFromSnapshot, serializeDemoResetPlan } = await import(
    "@/features/demo/demo-reset-snapshot"
  );

  const startedAt = performance.now();
  const db = await openLocalDb("memory");
  const [shop] = await db
    .select({ id: shops.id })
    .from(shops)
    .where(and(eq(shops.slug, DEMO_SHOP_SLUG), eq(shops.isDemo, true)));
  if (!shop) throw new Error("e2e db snapshot: the seed left no demo shop");

  const first = await resetDemoFromSnapshot(db, shop.id);
  const second = await resetDemoFromSnapshot(db, shop.id);
  const plan = capturedDemoResetPlan(db);
  if (first.mode !== "captured" || second.mode !== "snapshot" || !plan) {
    throw new Error(
      `e2e db snapshot: the resets ran as ${first.mode} then ${second.mode}; a server would re-seed anyway`,
    );
  }
  await db.execute(sql`vacuum (analyze)`);

  const client = db.$client;
  if (!("dumpDataDir" in client)) throw new Error("e2e db snapshot: not an embedded database");
  const dump = await client.dumpDataDir("none");
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(out, E2E_DB_SNAPSHOT_DATABASE), Buffer.from(await dump.arrayBuffer()));
  writeFileSync(path.join(out, E2E_DB_SNAPSHOT_PLAN), serializeDemoResetPlan(plan));
  await client.close();
  console.log(
    `e2e: database snapshot written in ${((performance.now() - startedAt) / 1000).toFixed(1)}s (${Math.round(dump.size / 1e6)} MB).`,
  );
}

const out = process.argv[2];
if (!out) throw new Error("usage: e2e-db-snapshot.ts <output directory>");
void build(out);
