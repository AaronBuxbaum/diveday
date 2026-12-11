import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { RESET_KEEPS } from "@/db/seed/reset-keeps";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { applyFacts, knownFactNames, resolveFacts } from "./index";
import { FactRefused } from "./refusal";

const ctx = fileScopedShopContext();

const SHARED_SHOP_SETTING_WRITERS: ReadonlyMap<string, string> = new Map([
  ["boatSafety", "boats: lowers the reef boat's certificate for the shared trip captures"],
  ["manifestOverCapacity", "boats: lowers a hull's capacity for the shared roll-call capture"],
]);

const sharedFacts = knownFactNames().filter((name) => {
  const resolution = resolveFacts([name]);
  return resolution.ok && resolution.facts.length === 1 && !resolution.facts[0]?.privateOnly;
});

async function rowsOf(db: AppDb, query: ReturnType<typeof sql>) {
  const result = await db.execute(query);
  return "rows" in result ? result.rows : result;
}

async function keptSettings(db: AppDb, shopId: string) {
  const carriers = await rowsOf(
    db,
    sql`select table_name from information_schema.columns where column_name = 'shop_id' and table_schema = 'public'`,
  );
  const withShop = new Set(
    carriers.map((row) => String((row as { table_name: string }).table_name)),
  );
  const kept: Record<string, string> = {};
  for (const table of Object.keys(RESET_KEEPS).sort()) {
    if (table === "shops") {
      kept[table] = JSON.stringify(await rowsOf(db, sql`select * from shops where id = ${shopId}`));
    } else if (withShop.has(table)) {
      kept[table] = JSON.stringify(
        await rowsOf(
          db,
          sql`select * from ${sql.identifier(table)} where shop_id = ${shopId} order by 1`,
        ),
      );
    }
  }
  return kept;
}

describe("a fact the shared demo shop may take", () => {
  it("finds enough shared facts to be worth asserting on", () => {
    expect(sharedFacts.length).toBeGreaterThan(40);
  });

  it.each(sharedFacts)("%s leaves every setting a reset keeps as written", async (name) => {
    const { db, shop } = ctx;
    const before = await keptSettings(db, shop.id);
    const [actor] = await rowsOf(
      db,
      sql`select people.id from people join person_roles on person_roles.person_id = people.id where people.shop_id = ${shop.id} and person_roles.role = 'owner' limit 1`,
    );
    try {
      await applyFacts([name], {
        db,
        shop,
        actorId: String((actor as { id: string }).id),
        now: nowDate(),
      });
    } catch (error) {
      if (!(error instanceof FactRefused)) throw error;
    }
    const after = await keptSettings(db, shop.id);
    const changed = Object.keys(after).filter((table) => after[table] !== before[table]);
    expect(changed.length > 0).toBe(SHARED_SHOP_SETTING_WRITERS.has(name));
  });
});
