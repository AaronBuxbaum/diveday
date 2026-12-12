import { eq, getTableName, or, type SQL, sql } from "drizzle-orm";
import { getTableConfig, type PgColumn, type PgTable } from "drizzle-orm/pg-core";
import type { DbExecutor } from "@/db/client";
import * as schema from "@/db/schema";

type ForeignKey = {
  parent: string;
  columns: PgColumn[];
  parentColumns: PgColumn[];
  clearedByParent: boolean;
};

type SchemaTable = {
  table: PgTable;
  shopId: PgColumn | undefined;
  foreignKeys: ForeignKey[];
};

function clearedThroughSiblings(keys: ForeignKey[]): ForeignKey[] {
  return keys.map((key) => ({
    ...key,
    clearedByParent: keys.some(
      (sibling) =>
        sibling.parent === key.parent &&
        sibling.clearedByParent &&
        sibling.columns.every((column) => key.columns.some(({ name }) => name === column.name)),
    ),
  }));
}

function schemaTables(): Map<string, SchemaTable> {
  const tables = new Map<string, SchemaTable>();
  for (const value of Object.values(schema)) {
    let config: ReturnType<typeof getTableConfig>;
    try {
      config = getTableConfig(value as PgTable);
    } catch {
      continue;
    }
    const name = getTableName(value as PgTable);
    if (tables.has(name)) continue;
    tables.set(name, {
      table: value as PgTable,
      shopId: config.columns.find((column) => column.name === "shop_id"),
      foreignKeys: clearedThroughSiblings(
        config.foreignKeys
          .map((key) => {
            const reference = key.reference();
            return {
              parent: getTableName(reference.foreignTable),
              columns: reference.columns,
              parentColumns: reference.foreignColumns,
              clearedByParent: key.onDelete === "cascade",
            };
          })
          .filter((key) => key.parent !== name),
      ),
    });
  }
  return tables;
}

function reachShop(tables: Map<string, SchemaTable>): Set<string> {
  const reached = new Set(
    [...tables].filter(([name, table]) => table.shopId || name === "shops").map(([name]) => name),
  );
  for (let grew = true; grew; ) {
    grew = false;
    for (const [name, table] of tables) {
      if (reached.has(name) || !table.foreignKeys.some((key) => reached.has(key.parent))) continue;
      reached.add(name);
      grew = true;
    }
  }
  return reached;
}

function childrenFirst(tables: Map<string, SchemaTable>, reached: Set<string>): string[] {
  const left = new Set(reached);
  const order: string[] = [];
  while (left.size > 0) {
    const free = [...left]
      .filter(
        (name) =>
          ![...left].some((other) =>
            tables
              .get(other)
              ?.foreignKeys.some((key) => key.parent === name && !key.clearedByParent),
          ),
      )
      .sort();
    if (free.length === 0) throw new Error(`shop rows: a foreign-key cycle among ${[...left]}`);
    for (const name of free) left.delete(name);
    order.push(...free);
  }
  return order;
}

const TABLES = schemaTables();
const SHOP_TABLES = reachShop(TABLES);

export const SHOP_DELETE_ORDER: readonly string[] = childrenFirst(TABLES, SHOP_TABLES);

export function shopTable(name: string): SchemaTable {
  const table = TABLES.get(name);
  if (!table) throw new Error(`shop rows: no table ${name}`);
  return table;
}

export function shopRows(name: string, shopId: string): SQL {
  if (name === "shops") return eq(schema.shops.id, shopId);
  const { shopId: column, foreignKeys } = shopTable(name);
  const ownShop = column ? [eq(column, shopId)] : [];
  const throughParents = foreignKeys
    .filter(
      (key) =>
        key.parent !== "shops" &&
        SHOP_TABLES.has(key.parent) &&
        !(column && shopTable(key.parent).shopId),
    )
    .map((key) => {
      const parent = shopTable(key.parent);
      return sql`(${sql.join(key.columns, sql`, `)}) in (select ${sql.join(key.parentColumns, sql`, `)} from ${parent.table} where ${shopRows(key.parent, shopId)})`;
    });
  const reach = [...ownShop, ...throughParents];
  if (reach.length === 0) throw new Error(`shop rows: ${name} reaches no shop`);
  return or(...reach) as SQL;
}

export type ShopRowsScope = (name: string, rows: SQL) => SQL | null;

export async function deleteShopRows(
  db: DbExecutor,
  shopId: string,
  scope: ShopRowsScope,
): Promise<void> {
  for (const name of SHOP_DELETE_ORDER) {
    const rows = scope(name, shopRows(name, shopId));
    if (rows) await db.delete(shopTable(name).table).where(rows);
  }
}
