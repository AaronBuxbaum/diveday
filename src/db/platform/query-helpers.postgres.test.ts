import { expect, it } from "vitest";
import { peopleWithRemoved, shops } from "@/db/schema/index";
import { describePostgres, postgresTestDb } from "@/test/postgres";
import { inLongList } from "./query-helpers";

describePostgres("inLongList on node-postgres", () => {
  it("binds one array, past the parameter limit and with every awkward character", async () => {
    const { db } = await postgresTestDb();
    const [shop] = await db
      .insert(shops)
      .values({ name: "Reef", slug: `long-list-${crypto.randomUUID()}`, timezone: "UTC" })
      .returning();
    if (!shop) throw new Error("shop insert failed");
    const [ada, bo] = await db
      .insert(peopleWithRemoved)
      .values(["Ada", 'Bo "B, {x}\\ Li'].map((fullName) => ({ shopId: shop.id, fullName })))
      .returning();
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
