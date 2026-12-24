import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { userAccounts } from "@/db/schema/index";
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
