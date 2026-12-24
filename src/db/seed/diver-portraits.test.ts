import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { peopleWithRemoved, shops } from "@/db/schema";
import { seededShopContext } from "@/test/db";
import { insertShop } from "@/test/rows";
import { customerDefs } from "./cast";
import { DEMO_DIVER_PORTRAITS, seedDiverPortraits } from "./diver-portraits";

it("seeds distinct bundled portraits for only part of the demo cast", async () => {
  const { db, shop } = await seededShopContext();
  const rows = await db
    .select()
    .from(peopleWithRemoved)
    .where(eq(peopleWithRemoved.shopId, shop.id));
  const hashes = new Set<string>();
  for (const [name, path] of Object.entries(DEMO_DIVER_PORTRAITS)) {
    const bytes = readFileSync(`public${path}`);
    hashes.add(createHash("sha256").update(bytes).digest("hex"));
    expect(rows.find((row) => row.fullName === name)?.staffPhotoPath).toBe(path);
  }
  expect(new Set(Object.values(DEMO_DIVER_PORTRAITS)).size).toBe(70);
  expect(hashes.size).toBe(70);
  expect(customerDefs.filter(({ fullName }) => !DEMO_DIVER_PORTRAITS[fullName])).toHaveLength(13);
  expect(rows.find((row) => row.fullName === "Lena Fischer")?.staffPhotoPath).toBeNull();
  expect(rows.find((row) => row.fullName === "Sam Whitfield")?.staffPhotoPath).toBeNull();
});

it("never writes to another shop or replaces a selected photo", async () => {
  const { db, shop } = await seededShopContext();
  const [priya] = await db
    .select()
    .from(peopleWithRemoved)
    .where(
      and(eq(peopleWithRemoved.shopId, shop.id), eq(peopleWithRemoved.fullName, "Priya Sharma")),
    );
  await db
    .update(peopleWithRemoved)
    .set({ staffPhotoPath: "/own.webp" })
    .where(eq(peopleWithRemoved.id, priya.id));
  await seedDiverPortraits(db, shop.id, [priya]);
  expect(
    (await db.select().from(peopleWithRemoved).where(eq(peopleWithRemoved.id, priya.id)))[0]
      .staffPhotoPath,
  ).toBe("/own.webp");
  await db
    .update(peopleWithRemoved)
    .set({ staffPhotoPath: null })
    .where(eq(peopleWithRemoved.id, priya.id));
  const otherShop = await insertShop(db, {
    name: "Other demo",
    slug: "other-portrait-demo",
    timezone: "UTC",
    isDemo: true,
  });
  await seedDiverPortraits(db, otherShop.id, [priya]);
  expect(
    (await db.select().from(peopleWithRemoved).where(eq(peopleWithRemoved.id, priya.id)))[0]
      .staffPhotoPath,
  ).toBeNull();
  await db.update(shops).set({ isDemo: false }).where(eq(shops.id, shop.id));
  await seedDiverPortraits(db, shop.id, [priya]);
  expect(
    (await db.select().from(peopleWithRemoved).where(eq(peopleWithRemoved.id, priya.id)))[0]
      .staffPhotoPath,
  ).toBeNull();
});
