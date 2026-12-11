import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { unseededTestDb } from "@/test/db";
import { UNSCOPED_FOREIGN_KEYS } from "./tenant-keys.pending";

describe("a shop's row points only at the same shop's rows", () => {
  it("scopes every foreign key between two shop-owned tables by shop_id", async () => {
    const db = await unseededTestDb();
    const result = await db.execute<{ key: string }>(sql`
      select c.conrelid::regclass::text || '.' || (
          select string_agg(a.attname, ',' order by k.ord)
          from unnest(c.conkey) with ordinality k(attnum, ord)
          join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.attnum
        ) || ' -> ' || c.confrelid::regclass::text as key
      from pg_constraint c
      join pg_attribute child_shop
        on child_shop.attrelid = c.conrelid and child_shop.attname = 'shop_id' and not child_shop.attisdropped
      join pg_attribute parent_shop
        on parent_shop.attrelid = c.confrelid and parent_shop.attname = 'shop_id' and not parent_shop.attisdropped
      where c.contype = 'f'
        and not (child_shop.attnum = any (c.conkey))
        and not exists (
          select 1 from pg_constraint scoped
          where scoped.contype = 'f'
            and scoped.conrelid = c.conrelid
            and scoped.confrelid = c.confrelid
            and scoped.conkey @> c.conkey
            and child_shop.attnum = any (scoped.conkey)
        )
      order by 1
    `);
    expect(result.rows.map((row) => row.key)).toEqual(UNSCOPED_FOREIGN_KEYS);
  });
});
