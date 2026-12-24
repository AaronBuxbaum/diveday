import { asc, desc, type SQL, sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import { QueryBuilder } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { cards, peopleWithRemoved, shops, waiverRecords } from "@/db/schema";
import { unseededTestDb } from "@/test/db";
import {
  freshEachTurn,
  inLongList,
  isTransactionExecutor,
  queryAll,
  queryBatches,
  UNIQUE_INDEX_NAMES,
  unshownOrder,
  violatesUniqueIndex,
} from "./query-helpers";

/** A driver error as it actually arrives: wrapped, with the SQLSTATE one layer down. */
function wrappedDriverError(fields: { code: string; constraint?: string }) {
  return new DrizzleQueryError("insert into ...", [], Object.assign(new Error("boom"), fields));
}

describe("unshownOrder", () => {
  it("orders by exactly the keys it is given", () => {
    const read = () => new QueryBuilder().select({ id: waiverRecords.id }).from(waiverRecords);
    const keys = [
      sql`${waiverRecords.integrityCheckedAt} asc nulls first`,
      desc(waiverRecords.createdAt),
      asc(waiverRecords.id),
    ] as const;
    expect(
      read()
        .orderBy(...unshownOrder(...keys))
        .toSQL(),
    ).toEqual(
      read()
        .orderBy(...keys)
        .toSQL(),
    );
  });
});

describe("reading a failed query's SQLSTATE", () => {
  /**
   * Naming the index is what lets a caller word one collision without also
   * swallowing an unrelated 23505 from another index the same write touched.
   */
  it("tells one unique index's violation from another's", () => {
    const error = wrappedDriverError({ code: "23505", constraint: "dive_sites_shop_name_unique" });
    expect(violatesUniqueIndex(error, "dive_sites_shop_name_unique")).toBe(true);
    expect(violatesUniqueIndex(error, "people_shop_email_unique")).toBe(false);
    expect(
      violatesUniqueIndex(error, "people_shop_email_unique", "dive_sites_shop_name_unique"),
    ).toBe(true);
    expect(
      violatesUniqueIndex(
        wrappedDriverError({ code: "23503", constraint: "people_shop_email_unique" }),
        "people_shop_email_unique",
      ),
    ).toBe(false);
  });

  it("names only unique indexes the migrated schema has", async () => {
    const db = await unseededTestDb();
    const { rows } = await db.execute<{ indexname: string }>(
      sql`select indexname from pg_indexes where schemaname = 'public' and indexdef like 'CREATE UNIQUE%'`,
    );
    const live = new Set(rows.map((row) => row.indexname));
    expect(UNIQUE_INDEX_NAMES.filter((name) => !live.has(name))).toEqual([]);
  });
});

describe("queryAll", () => {
  /**
   * A transaction is one checked-out client, so concurrent queries on it are
   * queued by `pg` and warned about ("Calling client.query() when the client is
   * already executing a query is deprecated ... will be removed in pg@9"). That
   * warning was the whole of what a `Promise.all` on `tx` bought — seen in
   * production on a counter check-in, whose readiness read runs inside
   * `checkInBooking`'s transaction.
   */
  it("runs one query at a time on a transaction, and at once on the pool", async () => {
    const db = await unseededTestDb();
    const overlapping = () => {
      let live = 0;
      let peak = 0;
      return {
        peak: () => peak,
        query: async () => {
          live += 1;
          peak = Math.max(peak, live);
          await new Promise((resolve) => setTimeout(resolve, 5));
          live -= 1;
          return live;
        },
      };
    };

    const pooled = overlapping();
    await queryAll(db, [pooled.query, pooled.query, pooled.query]);
    expect(pooled.peak()).toBe(3);

    await db.transaction(async (tx) => {
      const pinned = overlapping();
      await queryAll(tx, [pinned.query, pinned.query, pinned.query]);
      expect(pinned.peak()).toBe(1);
    });
  });

  it("answers with each query's result, in order, either way", async () => {
    const db = await unseededTestDb();
    const queries = [async () => "a" as const, async () => 2, async () => [true]];

    expect(await queryAll(db, queries)).toEqual(["a", 2, [true]]);
    await db.transaction(async (tx) => {
      expect(await queryAll(tx, queries)).toEqual(["a", 2, [true]]);
    });
  });

  it("knows a transaction from the pool for both drivers' executors", async () => {
    const db = await unseededTestDb();
    expect(isTransactionExecutor(db)).toBe(false);
    await db.transaction(async (tx) => {
      expect(isTransactionExecutor(tx)).toBe(true);
    });
  });
});

describe("queryBatches", () => {
  it("bounds pool work, preserves order and serializes transactions", async () => {
    const db = await unseededTestDb();
    const measure = async (executor: Parameters<typeof queryBatches>[0]) => {
      let live = 0;
      let peak = 0;
      const values = await queryBatches(
        executor,
        Array.from({ length: 11 }, (_, index) => async () => {
          live++;
          peak = Math.max(peak, live);
          await Promise.resolve();
          live--;
          return index;
        }),
        4,
      );
      expect(values).toEqual(Array.from({ length: 11 }, (_, index) => index));
      return peak;
    };
    expect(await measure(db)).toBe(4);
    await db.transaction(async (tx) => expect(await measure(tx)).toBe(1));
  });

  it("stops starting later batches after failure and rejects an invalid bound", async () => {
    const db = await unseededTestDb();
    const started: number[] = [];
    const error = new Error("count failed");
    await expect(
      queryBatches(
        db,
        Array.from({ length: 6 }, (_, index) => async () => {
          started.push(index);
          if (index === 1) throw error;
          return index;
        }),
        2,
      ),
    ).rejects.toBe(error);
    expect(started).toEqual([0, 1]);
    await expect(queryBatches(db, [], 0)).rejects.toThrow(RangeError);
  });
});

describe("inLongList", () => {
  it("matches uuid and text columns, an empty list matches nothing, and a list past the parameter limit runs", async () => {
    const db = await unseededTestDb();
    const [shop] = await db
      .insert(shops)
      .values({ name: "Reef", slug: "long-list", timezone: "UTC" })
      .returning();
    if (!shop) throw new Error("shop insert failed");
    const people = await db
      .insert(peopleWithRemoved)
      .values(["Ada", 'Bo "B, {x}\\ Li', "Cy"].map((fullName) => ({ shopId: shop.id, fullName })))
      .returning();
    const [ada, bo] = people;
    if (!ada || !bo) throw new Error("people insert failed");
    const named = async (where: SQL) =>
      (await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved).where(where))
        .map((row) => row.id)
        .sort();

    const many = Array.from({ length: 70_000 }, () => crypto.randomUUID());
    expect(await named(inLongList(peopleWithRemoved.id, [...many, ada.id, bo.id]))).toEqual(
      [ada.id, bo.id].sort(),
    );
    expect(await named(inLongList(peopleWithRemoved.fullName, [bo.fullName]))).toEqual([bo.id]);
    expect(await named(inLongList(peopleWithRemoved.id, []))).toEqual([]);
    expect(
      await db
        .select()
        .from(cards)
        .where(inLongList(cards.level, ["open_water"])),
    ).toEqual([]);
  });
});

describe("freshEachTurn", () => {
  it("hands back the very query it was given, unsent", () => {
    const query = Promise.resolve(1);
    expect(freshEachTurn(query)).toBe(query);
  });
});
