import { eq, inArray } from "drizzle-orm";
import { expect, it } from "vitest";
import { internalNotes, userAccounts } from "@/db/schema/index";
import { fileScopedShopContext } from "@/test/db";
import { insertPerson, insertStaff, insertUserAccount } from "@/test/rows";
import { anonymizeDiver } from "../anonymize";

const ctx = fileScopedShopContext();

it("leaves nothing saying an erased login's address was confirmed", async () => {
  const { db, shop } = ctx;
  const owner = await insertStaff(db, shop.id, ["owner"]);
  const diver = await insertPerson(db, shop.id, { fullName: "Ines Prado" });
  const account = await insertUserAccount(db, diver.id, {
    emailVerified: true,
    emailVerifiedAt: new Date("2026-08-01T12:00:00.000Z"),
  });

  const erased = await anonymizeDiver(db, {
    shopId: shop.id,
    personId: diver.id,
    actorPersonId: owner.id,
  });
  expect(erased.ok).toBe(true);

  const [row] = await db.select().from(userAccounts).where(eq(userAccounts.id, account.id));
  expect(row).toMatchObject({ status: "disabled", emailVerified: false, emailVerifiedAt: null });
});

it("deletes the notes about the erased diver and leaves another diver's", async () => {
  const { db, shop } = ctx;
  const owner = await insertStaff(db, shop.id, ["owner"]);
  const diver = await insertPerson(db, shop.id, { fullName: "Ines Prado" });
  const other = await insertPerson(db, shop.id, { fullName: "Tomas Vidal" });
  await db.insert(internalNotes).values(
    [diver, other].map((about) => ({
      shopId: shop.id,
      personId: about.id,
      body: "Prefers a long hose.",
      createdByPersonId: owner.id,
    })),
  );
  const erased = await anonymizeDiver(db, {
    shopId: shop.id,
    personId: diver.id,
    actorPersonId: owner.id,
  });
  expect(erased.ok).toBe(true);
  const left = await db
    .select({ about: internalNotes.personId })
    .from(internalNotes)
    .where(inArray(internalNotes.personId, [diver.id, other.id]));
  expect(left).toEqual([{ about: other.id }]);
});
