import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { DEV_STAFF_LOGINS } from "@/db/demo/dev-credentials";
import { peopleWithRemoved, shops, userAccounts } from "@/db/schema";
import { nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { otherShop } from "@/test/other-shop";
import {
  activateStaffAccount,
  dismissOrientation,
  getAccountContact,
  getAccountIdForPerson,
  isOrientationDismissed,
  markEmailVerified,
} from "./user-accounts";

// One seeded database for the file and a rolled-back transaction per test
// (src/test/db.ts, `fileScopedShopContext`).
const ctx = fileScopedShopContext();

async function seededPersonId(db: AppDb, email: string): Promise<string> {
  const [account] = await db
    .select({ personId: userAccounts.personId })
    .from(userAccounts)
    .where(eq(userAccounts.email, email))
    .limit(1);
  if (!account) throw new Error(`seeded account for ${email} missing`);
  return account.personId;
}

describe("orientation dismissal (in-memory PGlite)", () => {
  it("starts undismissed for a freshly seeded account", async () => {
    const { db } = ctx;
    const personId = await seededPersonId(db, DEV_STAFF_LOGINS.owner.email);
    expect(await isOrientationDismissed(db, { shopId: ctx.shop.id, personId })).toBe(false);
  });

  it("dismissing records the timestamp and reads back as dismissed", async () => {
    const { db } = ctx;
    const personId = await seededPersonId(db, DEV_STAFF_LOGINS.captain.email);
    expect(await isOrientationDismissed(db, { shopId: ctx.shop.id, personId })).toBe(false);

    await dismissOrientation(db, { shopId: ctx.shop.id, personId });
    expect(await isOrientationDismissed(db, { shopId: ctx.shop.id, personId })).toBe(true);
  });

  it("is scoped per account — dismissing one person's card leaves another's showing", async () => {
    const { db } = ctx;
    const captainId = await seededPersonId(db, DEV_STAFF_LOGINS.captain.email);
    const instructorId = await seededPersonId(db, DEV_STAFF_LOGINS.instructor.email);

    await dismissOrientation(db, { shopId: ctx.shop.id, personId: captainId });

    expect(await isOrientationDismissed(db, { shopId: ctx.shop.id, personId: captainId })).toBe(
      true,
    );
    expect(await isOrientationDismissed(db, { shopId: ctx.shop.id, personId: instructorId })).toBe(
      false,
    );
  });

  it("reads and writes nothing for a staffer asked for as another shop", async () => {
    const { db } = ctx;
    const personId = await seededPersonId(db, DEV_STAFF_LOGINS.divemaster.email);
    const elsewhere = { shopId: (await otherShop(db)).shop.id, personId };
    await dismissOrientation(db, elsewhere);
    expect(await isOrientationDismissed(db, { shopId: ctx.shop.id, personId })).toBe(false);
    await dismissOrientation(db, { shopId: ctx.shop.id, personId });
    expect(await isOrientationDismissed(db, elsewhere)).toBe(false);
    expect(await getAccountIdForPerson(db, elsewhere)).toBeNull();
  });

  it("an unknown person id reads as not dismissed rather than throwing", async () => {
    const { db } = ctx;
    expect(
      await isOrientationDismissed(db, {
        shopId: ctx.shop.id,
        personId: "00000000-0000-0000-0000-000000000000",
      }),
    ).toBe(false);
  });
});

describe("the account a person signs in with (in-memory PGlite)", () => {
  it("resolves a staff person to their one account", async () => {
    const { db } = ctx;
    const personId = await seededPersonId(db, DEV_STAFF_LOGINS.owner.email);
    const [account] = await db
      .select({ id: userAccounts.id })
      .from(userAccounts)
      .where(eq(userAccounts.personId, personId));
    expect(await getAccountIdForPerson(db, { shopId: ctx.shop.id, personId })).toBe(account?.id);
  });

  it("is null for a person with no account", async () => {
    const { db } = ctx;
    expect(
      await getAccountIdForPerson(db, {
        shopId: ctx.shop.id,
        personId: "00000000-0000-0000-0000-000000000000",
      }),
    ).toBeNull();
  });
});

describe("account-lifecycle mail language (docs ADR 20260731-per-person-notification-locale)", () => {
  it("stays on the shop's locale even when the staff member's person row carries one", async () => {
    // Staff-addressed mail — a welcome, a verify link, a password reset — must
    // never pick up `people.locale`. That column is a *diver's* first-hand
    // signal from their own booking/waiver request; a staff member's row could
    // only have picked one up by accident, and this join is the place that
    // would silently launder it into their inbox.
    const { db, shop } = ctx;
    const personId = await seededPersonId(db, DEV_STAFF_LOGINS.owner.email);
    await db.update(shops).set({ defaultLocale: "es-ES" }).where(eq(shops.id, shop.id));
    await db
      .update(peopleWithRemoved)
      .set({ locale: "en-US" })
      .where(eq(peopleWithRemoved.id, personId));

    const [account] = await db
      .select({ id: userAccounts.id })
      .from(userAccounts)
      .where(eq(userAccounts.personId, personId))
      .limit(1);
    if (!account) throw new Error("seeded owner account missing");

    const contact = await getAccountContact(db, account.id);
    expect(contact?.defaultLocale).toBe("es-ES");
  });
});

describe("activateStaffAccount (issue #3997)", () => {
  async function accountWith(db: AppDb, status: "invited" | "active" | "disabled") {
    const personId = await seededPersonId(db, DEV_STAFF_LOGINS.captain.email);
    const [account] = await db
      .update(userAccounts)
      .set({ status, hashedPassword: "original-hash" })
      .where(eq(userAccounts.personId, personId))
      .returning({ id: userAccounts.id });
    if (!account) throw new Error("seeded captain account missing");
    return account.id;
  }

  async function read(db: AppDb, id: string) {
    const [row] = await db
      .select({ status: userAccounts.status, hashedPassword: userAccounts.hashedPassword })
      .from(userAccounts)
      .where(eq(userAccounts.id, id));
    return row;
  }

  it("sets the password and activates an invited account", async () => {
    const { db } = ctx;
    const id = await accountWith(db, "invited");
    expect(await activateStaffAccount(db, id, "chosen-hash")).toBe(true);
    expect(await read(db, id)).toEqual({ status: "active", hashedPassword: "chosen-hash" });
  });

  it.each(["active", "disabled"] as const)("changes nothing on a %s account", async (status) => {
    const { db } = ctx;
    const id = await accountWith(db, status);
    expect(await activateStaffAccount(db, id, "attacker-hash")).toBe(false);
    expect(await read(db, id)).toEqual({ status, hashedPassword: "original-hash" });
  });
});

describe("a confirmed address (user_accounts_email_verified_with_instant)", () => {
  it.each([
    ["confirmed with no instant", { emailVerified: true, emailVerifiedAt: null }],
    ["an instant but not confirmed", { emailVerified: false, emailVerifiedAt: nowDate() }],
  ])("refuses %s", async (_name, values) => {
    const personId = await seededPersonId(ctx.db, DEV_STAFF_LOGINS.captain.email);
    await expect(
      ctx.db.update(userAccounts).set(values).where(eq(userAccounts.personId, personId)),
    ).rejects.toMatchObject({ cause: expect.objectContaining({ code: "23514" }) });
  });

  it("lets both product writers through", async () => {
    const personId = await seededPersonId(ctx.db, DEV_STAFF_LOGINS.captain.email);
    const [account] = await ctx.db
      .update(userAccounts)
      .set({ status: "invited" })
      .where(eq(userAccounts.personId, personId))
      .returning({ id: userAccounts.id });
    if (!account) throw new Error("seeded captain account missing");
    expect(await activateStaffAccount(ctx.db, account.id, "chosen-hash")).toBe(true);
    await expect(markEmailVerified(ctx.db, account.id)).resolves.toBeUndefined();
  });
});
