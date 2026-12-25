import { and, eq, gt, inArray, isNotNull, isNull, lte } from "drizzle-orm";
import { type VerifiedUser, verifyCredentials } from "@/db/certifications/credentials";
import type { AppTransaction, DbExecutor } from "@/db/client";
import { boundLockWaits } from "@/db/platform/lock-bounds";
import {
  accountSecurity,
  accountSignInChallenges,
  includingRemoved,
  people,
  peopleWithRemoved,
  personRoles,
  shops,
  userAccounts,
} from "@/db/schema";
import { isStaff } from "@/lib/accounts/authz";
import {
  createPendingHandle,
  hashPendingHandle,
  PENDING_SIGN_IN_ATTEMPTS,
  PENDING_SIGN_IN_TTL_SECONDS,
} from "@/lib/accounts/pending-sign-in";
import { demoBypassAccepted } from "@/lib/demo/demo-bypass";
import { toEmail } from "@/lib/people/email";
import { nowDate, nowMs } from "@/lib/time/clock";
import { verifyAccountSecondFactor } from "./account-security";

type PersistSession<T> = (tx: AppTransaction, verified: VerifiedUser) => Promise<T>;

// no-shop-ok: an account belongs to a person, not a shop
export async function cancelPendingSignIn(db: DbExecutor, handle: string | null): Promise<void> {
  if (handle)
    await db
      .delete(accountSignInChallenges)
      .where(eq(accountSignInChallenges.tokenHash, hashPendingHandle(handle)));
}

/** Read-only render lookup. Expiry ends validity immediately, regardless of cleanup. */
// no-shop-ok: an account belongs to a person, not a shop
export async function hasPendingSignIn(db: DbExecutor, handle: string | null): Promise<boolean> {
  if (!handle) return false;
  const [row] = await db
    .select({ id: accountSignInChallenges.id })
    .from(accountSignInChallenges)
    .innerJoin(userAccounts, eq(userAccounts.id, accountSignInChallenges.userAccountId))
    .innerJoin(people, eq(people.id, userAccounts.personId))
    .innerJoin(accountSecurity, eq(accountSecurity.userAccountId, userAccounts.id))
    .where(
      and(
        eq(accountSignInChallenges.tokenHash, hashPendingHandle(handle)),
        gt(accountSignInChallenges.expiresAt, nowDate()),
        gt(accountSignInChallenges.attemptsRemaining, 0),
        eq(userAccounts.status, "active"),
        isNull(people.anonymizedAt),
        isNotNull(accountSecurity.totpEnabledAt),
        eq(people.shopId, accountSignInChallenges.shopId),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Account -> person -> security -> challenge is the completion lock order. */
// no-shop-ok: an account belongs to a person, not a shop
export async function lockAccount(tx: AppTransaction, accountId: string) {
  const [account] = await tx
    .select()
    .from(userAccounts)
    .where(eq(userAccounts.id, accountId))
    .for("update");
  if (!account) return null;
  const [person] = await tx
    .select()
    .from(peopleWithRemoved)
    .where(and(eq(peopleWithRemoved.id, account.personId), isNull(peopleWithRemoved.deletedAt)))
    .for("no key update");
  const [security] = await tx
    .select()
    .from(accountSecurity)
    .where(eq(accountSecurity.userAccountId, accountId))
    .for("update");
  return { account, person, security };
}

// no-shop-ok: an account belongs to a person, not a shop
export async function startCredentialSignIn<T>(
  db: DbExecutor,
  input: { email: string; password: string; previousHandle: string | null },
  persist: PersistSession<T>,
) {
  // Replacing even a refused credential attempt revokes this browser's earlier proof.
  await cancelPendingSignIn(db, input.previousHandle);
  let proof: { hashedPassword: string | null; passwordMatches: boolean } | undefined;
  // Refused passwords never lock an account: known and unknown attempts retain the decoy policy.
  const checked = await verifyCredentials(db, input.email, input.password, (seen) => {
    proof = seen;
  });
  if (!checked || !proof) return { status: "invalid" as const };
  const observed = proof;
  return db.transaction(async (tx) => {
    await boundLockWaits(tx);
    const locked = await lockAccount(tx, checked.id);
    if (
      locked?.account.status !== "active" ||
      locked.account.email !== toEmail(input.email) ||
      locked.account.hashedPassword !== observed.hashedPassword ||
      !locked.person ||
      locked.person.id !== checked.personId ||
      locked.person.deletedAt ||
      locked.person.anonymizedAt
    )
      return { status: "invalid" as const };
    const [shop] = await tx.select().from(shops).where(eq(shops.id, locked.person.shopId));
    const roles = (
      await tx
        .select({ role: personRoles.role })
        .from(personRoles)
        .where(eq(personRoles.personId, locked.person.id))
    ).map((r) => r.role);
    if (
      !shop ||
      !isStaff(roles) ||
      (!observed.passwordMatches &&
        !demoBypassAccepted({
          shopIsDemo: shop.isDemo,
          accountEmail: locked.account.email,
          password: input.password,
        }))
    )
      return { status: "invalid" as const };
    const verified: VerifiedUser = {
      id: locked.account.id,
      email: locked.account.email,
      personId: locked.person.id,
      shopId: shop.id,
      shopSlug: shop.slug,
      name: locked.person.fullName,
      roles,
    };
    return finishFirstFactor(tx, verified, Boolean(locked.security?.totpEnabledAt), persist);
  });
}

// no-shop-ok: an account belongs to a person, not a shop
export async function completePendingSignIn<T>(
  db: DbExecutor,
  handle: string | null,
  code: string,
  allowAccount: (email: string) => Promise<boolean>,
  persist: PersistSession<T>,
) {
  if (!handle) return { status: "restart" as const };
  const digest = hashPendingHandle(handle);
  const [candidate] = await db
    .select({ accountId: accountSignInChallenges.userAccountId })
    .from(accountSignInChallenges)
    .where(eq(accountSignInChallenges.tokenHash, digest));
  if (!candidate) return { status: "restart" as const };
  return db.transaction(async (tx) => {
    await boundLockWaits(tx);
    const locked = await lockAccount(tx, candidate.accountId);
    const [challenge] = await tx
      .select()
      .from(accountSignInChallenges)
      .where(eq(accountSignInChallenges.tokenHash, digest))
      .for("update");
    if (!challenge) return { status: "restart" as const };
    const refuse = async () => {
      await tx.delete(accountSignInChallenges).where(eq(accountSignInChallenges.id, challenge.id));
      return { status: "restart" as const };
    };
    if (
      locked?.account.status !== "active" ||
      !locked.person ||
      locked.person.deletedAt ||
      locked.person.anonymizedAt ||
      locked.person.shopId !== challenge.shopId ||
      !locked.security?.totpEnabledAt ||
      challenge.expiresAt.getTime() <= nowMs() ||
      challenge.attemptsRemaining <= 0
    )
      return refuse();
    if (!(await allowAccount(locked.account.email))) return { status: "rate_limited" as const };
    const [shop] = await tx.select().from(shops).where(eq(shops.id, challenge.shopId));
    const roles = (
      await tx
        .select({ role: personRoles.role })
        .from(personRoles)
        .where(eq(personRoles.personId, locked.person.id))
    ).map((r) => r.role);
    if (!shop || !isStaff(roles)) return refuse();
    await tx
      .update(accountSignInChallenges)
      .set({ attemptsRemaining: challenge.attemptsRemaining - 1 })
      .where(eq(accountSignInChallenges.id, challenge.id));
    const accepted =
      /^[A-Za-z0-9-]{6,32}$/.test(code) &&
      (await verifyAccountSecondFactor(tx, locked.account.id, code));
    if (!accepted) {
      if (challenge.attemptsRemaining === 1) return refuse();
      return { status: "invalid_code" as const };
    }
    await tx.delete(accountSignInChallenges).where(eq(accountSignInChallenges.id, challenge.id));
    const verified: VerifiedUser = {
      id: locked.account.id,
      email: locked.account.email,
      personId: locked.person.id,
      shopId: shop.id,
      shopSlug: shop.slug,
      name: locked.person.fullName,
      roles,
    };
    return { status: "signed_in" as const, value: await persist(tx, verified) };
  });
}

/** Shared by password and email proofs; only this path decides whether TOTP is required. */
export async function finishFirstFactor<T>(
  tx: AppTransaction,
  verified: VerifiedUser,
  needsSecondFactor: boolean,
  persist: PersistSession<T>,
) {
  if (!needsSecondFactor)
    return { status: "signed_in" as const, value: await persist(tx, verified) };
  const expired = tx
    .select({ id: accountSignInChallenges.id })
    .from(accountSignInChallenges)
    .where(lte(accountSignInChallenges.expiresAt, nowDate()))
    .limit(50);
  await tx.delete(accountSignInChallenges).where(inArray(accountSignInChallenges.id, expired));
  const [account] = await tx
    .select({ id: userAccounts.id })
    .from(userAccounts)
    .innerJoin(includingRemoved(peopleWithRemoved), eq(peopleWithRemoved.id, userAccounts.personId))
    .where(and(eq(userAccounts.id, verified.id), eq(peopleWithRemoved.shopId, verified.shopId)));
  if (!account) throw new Error("the account signing in belongs to another shop");
  const handle = createPendingHandle();
  await tx.insert(accountSignInChallenges).values({
    shopId: verified.shopId,
    userAccountId: verified.id,
    tokenHash: hashPendingHandle(handle),
    expiresAt: new Date(nowMs() + PENDING_SIGN_IN_TTL_SECONDS * 1000),
    attemptsRemaining: PENDING_SIGN_IN_ATTEMPTS,
  });
  return { status: "pending" as const, handle };
}
