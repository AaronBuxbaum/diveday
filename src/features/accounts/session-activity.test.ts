import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { accountSessions, peopleWithRemoved, userAccounts } from "@/db/schema/index";
import { STAFF_IDLE_LIMIT_MS } from "@/lib/accounts/session-idle";
import { DAY_MS, nowDate } from "@/lib/time/clock";
import { fileScopedShopContext } from "@/test/db";
import { touchStaffSession } from "./session-activity";

const ctx = fileScopedShopContext();

async function fixture() {
  const { db, shop } = ctx;
  const [account] = await db
    .select({ accountId: userAccounts.id, personId: peopleWithRemoved.id })
    .from(userAccounts)
    .innerJoin(peopleWithRemoved, eq(peopleWithRemoved.id, userAccounts.personId))
    .where(eq(peopleWithRemoved.shopId, shop.id))
    .limit(1);
  if (!account) throw new Error("seeded account missing");
  const now = nowDate();
  const [session] = await db
    .insert(accountSessions)
    .values({
      userAccountId: account.accountId,
      token: crypto.randomUUID(),
      expiresAt: new Date(now.getTime() + STAFF_IDLE_LIMIT_MS),
      personId: account.personId,
      shopId: shop.id,
      shopSlug: shop.slug,
      roles: ["owner"],
      name: "Staff",
      lastHumanActivityAt: new Date(now.getTime() - 1000),
    })
    .returning();
  if (!session) throw new Error("session missing");
  return { db, shop, account, session, now };
}

describe("server-recorded staff activity", () => {
  it("updates only the active matching session and never a different tenant or account", async () => {
    const { db, shop, account, session, now } = await fixture();
    const key = {
      sessionId: session.id,
      userAccountId: account.accountId,
      personId: account.personId,
      shopId: shop.id,
    };
    expect(await touchStaffSession(db, { ...key, shopId: crypto.randomUUID() }, () => now)).toBe(
      false,
    );
    expect(
      await touchStaffSession(db, { ...key, userAccountId: crypto.randomUUID() }, () => now),
    ).toBe(false);
    expect(await touchStaffSession(db, key, () => now)).toBe(true);
    const [row] = await db.select().from(accountSessions).where(eq(accountSessions.id, session.id));
    expect(row?.lastHumanActivityAt).toEqual(now);
  });

  it("keeps a counter tablet signed in across a weekend off (issue #4063)", async () => {
    const { db, shop, account, session, now } = await fixture();
    await db
      .update(accountSessions)
      .set({ lastHumanActivityAt: new Date(now.getTime() - 3 * DAY_MS) })
      .where(eq(accountSessions.id, session.id));
    const key = {
      sessionId: session.id,
      userAccountId: account.accountId,
      personId: account.personId,
      shopId: shop.id,
    };
    expect(await touchStaffSession(db, key, () => now)).toBe(true);
  });

  it("cannot revive a session at the idle boundary or after revocation", async () => {
    const { db, shop, account, session, now } = await fixture();
    const key = {
      sessionId: session.id,
      userAccountId: account.accountId,
      personId: account.personId,
      shopId: shop.id,
    };
    await db
      .update(accountSessions)
      .set({ lastHumanActivityAt: new Date(now.getTime() - STAFF_IDLE_LIMIT_MS) })
      .where(eq(accountSessions.id, session.id));
    expect(await touchStaffSession(db, key, () => now)).toBe(false);
    await db.delete(accountSessions).where(eq(accountSessions.id, session.id));
    expect(await touchStaffSession(db, key, () => now)).toBe(false);
  });
});
