import { and, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { canPerson } from "@/db/accounts/authz";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { personRoles, userAccounts } from "@/db/schema";
import { createDiver } from "@/features/people/divers/store";
import { fileScopedShopContext, type seededShopContext } from "@/test/db";

const ctx = fileScopedShopContext();

describe("export privilege re-check (database, not JWT)", () => {
  async function personIdForEmail(
    db: Awaited<ReturnType<typeof seededShopContext>>["db"],
    email: string,
  ) {
    const [account] = await db
      .select({ personId: userAccounts.personId })
      .from(userAccounts)
      .where(eq(userAccounts.email, email))
      .limit(1);
    if (!account) throw new Error(`no account for ${email}`);
    return account.personId;
  }

  it("passes a current owner and refuses roles the token might overstate", async () => {
    const { db, shop } = ctx;
    const owner = await personIdForEmail(db, DEV_STAFF_LOGINS.owner.email);
    expect(await canPerson(db, shop.id, owner, "exportShopData")).toBe(true);

    // A captain is staff everywhere else, but not accountable for the
    // roster's medical evidence.
    const captain = await personIdForEmail(db, DEV_STAFF_LOGINS.captain.email);
    expect(await canPerson(db, shop.id, captain, "exportShopData")).toBe(false);

    // A diver with no login can never export, and neither can an owner id
    // presented against a shop it does not belong to.
    const diver = await createDiver(db, { shopId: shop.id, fullName: "No Login Nora" });
    if (!diver) throw new Error("diver insert failed");
    expect(await canPerson(db, shop.id, diver.id, "exportShopData")).toBe(false);
    expect(
      await canPerson(db, "00000000-0000-0000-0000-000000000000", owner, "exportShopData"),
    ).toBe(false);
  });

  it("revokes access the moment the accountable roles are removed, before any token expires", async () => {
    const { db, shop } = ctx;
    const owner = await personIdForEmail(db, DEV_STAFF_LOGINS.owner.email);
    // The seed gives Dana both accountable roles; a demotion removes both.
    for (const role of ["owner", "manager"] as const) {
      await db
        .delete(personRoles)
        .where(and(eq(personRoles.personId, owner), eq(personRoles.role, role)));
    }
    expect(await canPerson(db, shop.id, owner, "exportShopData")).toBe(false);
  });

  it("revokes access the moment the login is disabled", async () => {
    const { db, shop } = ctx;
    const owner = await personIdForEmail(db, DEV_STAFF_LOGINS.owner.email);
    await db
      .update(userAccounts)
      .set({ status: "disabled" })
      .where(eq(userAccounts.personId, owner));
    expect(await canPerson(db, shop.id, owner, "exportShopData")).toBe(false);
  });
});
