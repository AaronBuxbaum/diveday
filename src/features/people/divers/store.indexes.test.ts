import { describe, expect, it } from "vitest";
import { seededShopContext } from "@/test/db";
import { thrownViolation, whileViolating } from "@/test/unique-violation";
import { createDiver, deleteDiver, editDiver, restoreDiver } from "./store";

const EMAIL = "people_shop_email_unique";
const OTHER = "people_shop_id_id_unique";

async function diver() {
  const { db, shop } = await seededShopContext();
  const person = await createDiver(db, { shopId: shop.id, fullName: "Ida Index" });
  if (!person) throw new Error("diver did not insert");
  return { db, shopId: shop.id, personId: person.id };
}

describe("diver writes and the indexes on people", () => {
  it("createDiver answers null for a taken address alone", async () => {
    const { db, shopId } = await diver();
    const create = () => createDiver(db, { shopId, email: "new@example.com" });
    expect(await whileViolating(db, "people", EMAIL, create)).toBeNull();
    await expect(whileViolating(db, "people", OTHER, create)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
  });

  it("editDiver words a taken address alone", async () => {
    const { db, shopId, personId } = await diver();
    const save = () =>
      editDiver(db, { shopId, personId, fullName: "Ida Index", email: "new@example.com" });
    expect(await whileViolating(db, "people", EMAIL, save)).toEqual({
      ok: false,
      reason: "email_in_use",
    });
    await expect(whileViolating(db, "people", OTHER, save)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
  });

  it("restoreDiver refuses for a taken address alone", async () => {
    const { db, shopId, personId } = await diver();
    await deleteDiver(db, shopId, personId);
    const restore = () => restoreDiver(db, shopId, personId);
    await expect(whileViolating(db, "people", OTHER, restore)).rejects.toMatchObject(
      thrownViolation(OTHER),
    );
    expect(await whileViolating(db, "people", EMAIL, restore)).toBe(false);
  });
});
