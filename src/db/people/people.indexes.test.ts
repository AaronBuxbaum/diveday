import { describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/db/client";
import { peopleWithRemoved } from "@/db/schema";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { findOrCreatePerson } from "./people";

/** Runs between the first read and the insert, which is where a racing writer lands. */
const race = vi.hoisted(() => ({ run: async () => {} }));
vi.mock("./person-phone", () => ({
  storedPhone: async () => {
    await race.run();
    return null;
  },
}));

const OTHER = "people_shop_id_id_unique";
const input = (shopId: string) => ({
  shopId,
  fullName: "Nora Quinn",
  email: "nora.race@example.com",
  origin: "counter" as const,
});

async function winner(db: AppDb, shopId: string) {
  const { fullName, email } = input(shopId);
  await db.insert(peopleWithRemoved).values({ shopId, fullName, email });
}

describe("findOrCreatePerson and the indexes on people", () => {
  it("converges on the racing writer who took the address", async () => {
    const { db, shop } = await seededShopContext();
    race.run = () => winner(db, shop.id);
    expect(await findOrCreatePerson(db, input(shop.id))).toMatchObject({
      created: false,
      nameMatches: true,
    });
  });

  it("throws any other index", async () => {
    const { db, shop } = await seededShopContext();
    race.run = async () => {};
    await expect(
      whileViolating(db, "people", OTHER, () => findOrCreatePerson(db, input(shop.id))),
    ).rejects.toMatchObject(thrownViolation(OTHER));
  });
});
