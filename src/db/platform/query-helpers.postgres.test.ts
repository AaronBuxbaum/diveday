import { expect, it } from "vitest";
import { peopleWithRemoved } from "@/db/schema/index";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { insertEach, insertPerson, insertShop } from "@/test/rows";
import { inLongList } from "./query-helpers";

describePostgres("inLongList on node-postgres", () => {
  it("binds one array, past the parameter limit and with every awkward character", async () => {
    const { db } = await postgresTestDb();
    const shop = await insertShop(db, {
      name: "Reef",
      slug: `long-list-${crypto.randomUUID()}`,
      timezone: "UTC",
    });
    const [ada, bo] = await insertEach(
      ["Ada", 'Bo "B, {x}\\ Li'].map((fullName) => ({ shopId: shop.id, fullName })),
      (row) => insertPerson(db, row.shopId, row),
    );
    if (!ada || !bo) throw new Error("people insert failed");
    const many = Array.from({ length: 70_000 }, () => crypto.randomUUID());
    const read = async (where: ReturnType<typeof inLongList>) =>
      (await db.select({ id: peopleWithRemoved.id }).from(peopleWithRemoved).where(where)).map(
        (row) => row.id,
      );
    expect(await read(inLongList(peopleWithRemoved.id, [...many, ada.id]))).toEqual([ada.id]);
    expect(await read(inLongList(peopleWithRemoved.fullName, [bo.fullName]))).toEqual([bo.id]);
  });
});
