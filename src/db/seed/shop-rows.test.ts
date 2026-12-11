import { eq, getTableName } from "drizzle-orm";
import { getTableConfig, type PgTable } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { seededTestDb } from "@/test/db";
import { deleteShopRows, SHOP_DELETE_ORDER, shopRows, shopTable } from "./shop-rows";

function schemaTables() {
  return Object.values(schema).flatMap((value) => {
    try {
      return [{ name: getTableName(value as PgTable), config: getTableConfig(value as PgTable) }];
    } catch {
      return [];
    }
  });
}

describe("SHOP_DELETE_ORDER", () => {
  it("reaches every table with a shop_id column", () => {
    const carriers = schemaTables()
      .filter(({ config }) => config.columns.some((column) => column.name === "shop_id"))
      .map(({ name }) => name);
    expect(carriers.length).toBeGreaterThan(100);
    expect(carriers.filter((name) => !SHOP_DELETE_ORDER.includes(name))).toEqual([]);
  });

  it("puts every child before a parent it blocks", () => {
    const position = new Map(SHOP_DELETE_ORDER.map((name, index) => [name, index]));
    const blocked = SHOP_DELETE_ORDER.flatMap((child) =>
      shopTable(child)
        .foreignKeys.filter((key) => !key.clearedByParent && position.has(key.parent))
        .filter((key) => (position.get(key.parent) ?? 0) < (position.get(child) ?? 0))
        .map((key) => `${child} -> ${key.parent}`),
    );
    expect(blocked).toEqual([]);
    expect(SHOP_DELETE_ORDER.at(-1)).toBe("shops");
  });
});

describe("deleteShopRows", () => {
  it("deletes a fully seeded demo shop without a foreign-key refusal and leaves none of it", async () => {
    const db = await seededTestDb({ history: true });
    const [shop] = await db
      .select({ id: schema.shops.id })
      .from(schema.shops)
      .where(eq(schema.shops.slug, "blue-mantis"));
    if (!shop) throw new Error("test setup: the canonical demo shop is missing");
    await db.transaction(async (tx) => {
      await deleteShopRows(tx, shop.id, (_name, rows) => rows);
    });
    const left: string[] = [];
    for (const name of SHOP_DELETE_ORDER) {
      const rows = await db.select().from(shopTable(name).table).where(shopRows(name, shop.id));
      if (rows.length > 0) left.push(name);
    }
    expect(left).toEqual([]);
  }, 60_000);
});
