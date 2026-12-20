import { randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { expect, it } from "vitest";
import type { AppDb } from "@/db/client";
import { capabilities, peopleWithRemoved, personRoles, shops, userAccounts } from "@/db/schema";
import { removeStaffMember } from "@/features/accounts/staff-accounts";
import { describePostgres, holdRowLock, postgresTestDb, waitForLockWaiters } from "@/test/postgres";
import { consumeAccountToken, issueAccountToken } from "./account-tokens";
import { setAccountPassword } from "./user-accounts";

/**
 * One-time account tokens under genuine contention.
 *
 * A reset or invite link spent twice is two sessions' worth of trust from one
 * email. `consumeAccountToken` is a single conditional `UPDATE … WHERE
 * used_at IS NULL`: under READ COMMITTED a second updater blocked on the row
 * re-reads it once the first commits, finds `used_at` set, and matches
 * nothing. PGlite never blocks, so this is the one place that is exercised.
 *
 * The account row is locked first, so two demo links minted at once leave one
 * live, and two reset links finished at once leave one spent and the other
 * revoked.
 *
 * Each test asserts the outcome (one consumer, one live token), never who won;
 * the gate only makes the contenders simultaneous (docs/engineering/testing.md,
 * "Reading a race test correctly"). Removing `isNull(capabilities.usedAt)`
 * from the spend (`spendCapability`) makes both taps succeed; removing the account-row lock
 * from the issue leaves more than one live token.
 */

async function account(db: AppDb, status: "active" | "invited" = "active") {
  return (await accountWithPerson(db, status)).userAccountId;
}

async function accountWithPerson(db: AppDb, status: "active" | "invited" = "active") {
  const suffix = randomBytes(4).toString("hex");
  const [shop] = await db
    .insert(shops)
    .values({ name: `Tokens ${suffix}`, slug: `tokens-${suffix}`, timezone: "UTC" })
    .returning();
  if (!shop) throw new Error("shop insert returned no row");
  const email = `tokens-${suffix}@example.com`;
  const [person] = await db
    .insert(peopleWithRemoved)
    .values({ shopId: shop.id, fullName: "Token Holder", email })
    .returning();
  if (!person) throw new Error("person insert returned no row");
  // An invite is only minted for someone who holds a staff role.
  await db.insert(personRoles).values({ personId: person.id, role: "instructor" });
  const [row] = await db
    .insert(userAccounts)
    .values({ personId: person.id, email, hashedPassword: "x", status })
    .returning();
  if (!row) throw new Error("account insert returned no row");
  return { userAccountId: row.id, personId: person.id, shopId: shop.id };
}

describePostgres("account tokens under real concurrency", () => {
  it.each(["password_reset", "invite"] as const)(
    "lets exactly one of two simultaneous taps spend one %s token",
    async (purpose) => {
      const pg = await postgresTestDb();
      // An invite is spent only on an account still waiting to accept it.
      const userAccountId = await account(pg.db, purpose === "invite" ? "invited" : "active");
      const issued = await issueAccountToken(pg.db, { userAccountId, purpose });

      const gate = await holdRowLock(
        pg,
        sql`select id from capabilities where id = ${issued.tokenId} for update`,
      );
      const taps = [0, 1].map(() =>
        consumeAccountToken(pg.connect(), { token: issued.token, purpose }),
      );
      await waitForLockWaiters(pg.db, 2);
      await gate.release();
      const outcomes = await Promise.all(taps);

      expect(outcomes.filter((outcome) => outcome !== null)).toEqual([{ userAccountId }]);
    },
  );

  it("finishes one of two reset links tapped at once and revokes the other", async () => {
    const pg = await postgresTestDb();
    const userAccountId = await account(pg.db);
    const links = [
      await issueAccountToken(pg.db, { userAccountId, purpose: "password_reset" }),
      await issueAccountToken(pg.db, { userAccountId, purpose: "password_reset" }),
    ];

    const gate = await holdRowLock(
      pg,
      sql`select id from user_accounts where id = ${userAccountId} for update`,
    );
    const taps = links.map((link) =>
      pg.connect().transaction(async (tx) => {
        const claim = await consumeAccountToken(tx, {
          token: link.token,
          purpose: "password_reset",
        });
        if (claim) await setAccountPassword(tx, claim.userAccountId, "y");
        return claim;
      }),
    );
    await waitForLockWaiters(pg.db, 2);
    await gate.release();
    const outcomes = await Promise.all(taps);

    expect(outcomes.filter((outcome) => outcome !== null)).toEqual([{ userAccountId }]);
    const unspent = await pg.db
      .select({ revokedAt: capabilities.revokedAt })
      .from(capabilities)
      .where(and(eq(capabilities.userAccountId, userAccountId), isNull(capabilities.usedAt)));
    expect(unspent).toEqual([{ revokedAt: expect.any(Date) }]);
  });

  it("leaves one live demo link when two are requested at once", async () => {
    const pg = await postgresTestDb();
    const userAccountId = await account(pg.db);

    const gate = await holdRowLock(
      pg,
      sql`select id from user_accounts where id = ${userAccountId} for update`,
    );
    const requests = [0, 1].map(() =>
      issueAccountToken(pg.connect(), { userAccountId, purpose: "demo_sign_in" }),
    );
    await waitForLockWaiters(pg.db, 2);
    await gate.release();
    await Promise.all(requests);

    const live = await pg.db
      .select({ id: capabilities.id })
      .from(capabilities)
      .where(
        and(
          eq(capabilities.userAccountId, userAccountId),
          isNull(capabilities.usedAt),
          isNull(capabilities.revokedAt),
        ),
      );
    expect(live).toHaveLength(1);
  });

  it.each(["password_reset", "email_verification"] as const)(
    "lets a removal and a %s spend meet on one account without a deadlock",
    async (purpose) => {
      const pg = await postgresTestDb();
      const { userAccountId, personId, shopId } = await accountWithPerson(pg.db);
      const issued = await issueAccountToken(pg.db, { userAccountId, purpose });

      // Both contenders park on the account row; the removal then withdraws the links and the
      // spend writes the account, so a spend that took the link first would wait on the other
      // for a lock it holds.
      const gate = await holdRowLock(
        pg,
        sql`select id from user_accounts where id = ${userAccountId} for update`,
      );
      const removal = removeStaffMember(pg.connect(), { shopId, personId, userAccountId });
      const spend = pg.connect().transaction(async (tx) => {
        const claim = await consumeAccountToken(tx, { token: issued.token, purpose });
        if (claim) await setAccountPassword(tx, claim.userAccountId, "y");
        return claim;
      });
      await waitForLockWaiters(pg.db, 2);
      await gate.release();
      const [removed, spent] = await Promise.all([removal, spend]);

      // One winner each way round, never a 40P01: either the spend ran first and the removal
      // then withdrew nothing, or the removal ran first and the spend found a disabled account.
      expect(removed).toEqual({ ok: true });
      if (spent) expect(spent).toEqual({ userAccountId });
    },
  );
});
