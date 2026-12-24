import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { listStaff } from "@/db/trips/trips";
import { seededShopContext } from "@/test/db";
import { insertPerson, insertRoles } from "@/test/rows";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { MERGE_COLLISION_INDEXES, mergeDiverRecords } from "./diver-merge";
import { movedPersonTables } from "./person-columns";

const OTHER = "people_shop_id_id_unique";

describe("mergeDiverRecords and unique collisions", () => {
  it("answers for every unique index a moved person_id is part of, and no other", async () => {
    const { db } = await seededShopContext();
    const { rows } = await db.execute<{ tablename: string; indexname: string }>(
      sql`select tablename, indexname from pg_indexes where schemaname = 'public'
        and indexdef like 'CREATE UNIQUE%' and indexdef ~ '[( ]person_id[,)]'`,
    );
    const moved = new Set<string>(movedPersonTables());
    const expected = rows.filter((row) => moved.has(row.tablename)).map((row) => row.indexname);
    // The kept record takes an address too.
    expect([...MERGE_COLLISION_INDEXES].sort()).toEqual(
      [...expected, "people_shop_email_unique"].sort(),
    );
  });

  it("words a collision on one of them, and throws any other", async () => {
    const { db, shop } = await seededShopContext();
    const [actor] = (await listStaff(db, shop.id)).filter((entry) => entry.roles.includes("owner"));
    const source = await insertPerson(db, shop.id, { fullName: "Maya Rivera", roles: [] });
    const survivor = await insertPerson(db, shop.id, {
      fullName: "Maya Rivera",
      email: "maya@example.com",
      roles: [],
    });
    if (!actor || !source || !survivor) throw new Error("fixture insert failed");
    await insertRoles(db, source.id, "diver");
    await insertRoles(db, survivor.id, "diver");
    const merge = () =>
      mergeDiverRecords({
        db,
        shopId: shop.id,
        personId: source.id,
        survivorId: survivor.id,
        actorPersonId: actor.person.id,
      });
    await expect(whileViolating(db, "people", OTHER, merge)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
    expect(await whileViolating(db, "people", "people_shop_email_unique", merge)).toEqual({
      ok: false,
      reason: "record_conflict",
    });
  });
});
