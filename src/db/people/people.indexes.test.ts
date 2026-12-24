import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { peopleWithRemoved } from "@/db/schema";
import { toEmail } from "@/lib/people/email";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating, withRacingWriter } from "@/test/unique-violation";
import { findOrCreatePerson } from "./people";

const OTHER = "people_shop_id_id_unique";
const input = (shopId: string) => ({
  shopId,
  fullName: "Nora Quinn",
  email: toEmail("nora.race@example.com"),
  origin: "counter" as const,
});

async function winner(db: AppDb, shopId: string) {
  const { fullName, email } = input(shopId);
  await db.insert(peopleWithRemoved).values({ shopId, fullName, email });
}

describe("findOrCreatePerson and the indexes on people", () => {
  it("converges on the racing writer who took the address", async () => {
    const { db, shop } = await seededShopContext();
    const racing = withRacingWriter(db, 0, () => winner(db, shop.id));
    expect(await findOrCreatePerson(racing, input(shop.id))).toMatchObject({
      created: false,
      nameMatches: true,
    });
  });

  it("throws any other index", async () => {
    const { db, shop } = await seededShopContext();
    await expect(
      whileViolating(db, "people", OTHER, () => findOrCreatePerson(db, input(shop.id))),
    ).rejects.toMatchObject(thrownViolation(OTHER));
  });
});
