import { beginTotpEnrollment, grantStepUp } from "@/db/accounts/account-security";
import {
  authorizeFactorManagementPassword,
  beginPasskeyAuthentication,
  beginPasskeyRegistration,
  beginProtectedTotpEnrollment,
  enableProtectedTotp,
  listAccountPasskeys,
  registerAccountPasskey,
  renameAccountPasskey,
  revokeAccountPasskey,
  verifyPasskeyStepUp,
} from "@/db/accounts/passkeys";
import { finishFirstFactor } from "@/db/accounts/sign-in-challenges";
import { getAccountIdForPerson } from "@/db/accounts/user-accounts";
import type { AppDb } from "@/db/client";
import { accountSessions } from "@/db/schema";
import { hashPassword } from "@/lib/accounts/password-hashing";
import { totpCode } from "@/lib/accounts/totp";
import { passkeyAuthenticator } from "@/test/passkey-authenticator";
import { insertStaff } from "@/test/rows";
import type { ShopA } from "../fixture";
import { call, type Scene, scene } from "../scene";

const RP = { origin: "https://diveday.app", rpId: "diveday.app" };
const PASSWORD = "Known recovery password 2026!";

async function signedIn(db: AppDb, a: ShopA) {
  const owner = await insertStaff(db, a.shopId, ["owner"], {
    fullName: "Signed In Owner",
    account: { hashedPassword: await hashPassword(PASSWORD) },
  });
  const accountId = await getAccountIdForPerson(db, { shopId: a.shopId, personId: owner.id });
  if (!accountId) throw new Error("the owner has no account");
  const [session] = await db
    .insert(accountSessions)
    .values({
      userAccountId: accountId,
      personId: owner.id,
      shopId: a.shopId,
      shopSlug: "blue-mantis",
      roles: ["owner"],
      name: "Signed In Owner",
      token: "cross-shop-session",
      expiresAt: new Date(a.now.getTime() + 86_400_000),
    })
    .returning({ id: accountSessions.id });
  if (!session) throw new Error("no session was written");
  return { personId: owner.id, accountId, sessionId: session.id };
}

async function enrolling(db: AppDb, a: ShopA) {
  const held = await signedIn(db, a);
  const enrollment = await beginTotpEnrollment(db, held.accountId);
  if (!enrollment) throw new Error("no TOTP enrollment began");
  return { ...held, secret: enrollment.secret };
}

async function registering(db: AppDb, a: ShopA) {
  const held = await signedIn(db, a);
  const binding = {
    userAccountId: held.accountId,
    accountSessionId: held.sessionId,
    shopId: a.shopId,
  };
  const authenticator = passkeyAuthenticator();
  const start = await beginPasskeyRegistration(db, binding, RP, null);
  if (!start) throw new Error("no passkey registration began");
  const response = authenticator.register(start.options.challenge, RP.origin, RP.rpId);
  return { ...held, binding, authenticator, registration: { handle: start.handle, response } };
}

async function keyed(db: AppDb, a: ShopA) {
  const held = await registering(db, a);
  const registered = await registerAccountPasskey(db, held.binding, {
    rp: RP,
    ...held.registration,
    name: "Desk phone",
  });
  const [key] = await listAccountPasskeys(db, held.accountId, a.shopId);
  if (!registered || !key) throw new Error("no passkey was registered");
  await grantStepUp(db, { ...held.binding, purpose: "security" });
  return { ...held, keyId: key.id };
}

async function steppingUp(db: AppDb, a: ShopA) {
  const held = await keyed(db, a);
  const attempt = await beginPasskeyAuthentication(db, RP, null, held.binding, "money");
  const response = held.authenticator.authenticate(attempt.options.challenge, RP.origin, RP.rpId);
  return { ...held, assertion: { handle: attempt.handle, response } };
}

function bindingFor(shopId: string, held: { accountId: string; sessionId: string }) {
  return { userAccountId: held.accountId, accountSessionId: held.sessionId, shopId };
}

export const ACCOUNTS_FACTOR_SCENES: readonly Scene[] = [
  scene(signedIn, ({ shopId }, held) => {
    const binding = bindingFor(shopId, held);
    return [
      call(authorizeFactorManagementPassword, binding, PASSWORD),
      call(beginProtectedTotpEnrollment, binding),
      call(beginPasskeyRegistration, binding, RP, null),
      call(beginPasskeyAuthentication, RP, null, binding, "security"),
    ];
  }),
  scene(enrolling, ({ shopId }, held) => [
    call(enableProtectedTotp, bindingFor(shopId, held), totpCode(held.secret)),
  ]),
  scene(registering, ({ shopId }, held) => [
    call(registerAccountPasskey, bindingFor(shopId, held), {
      rp: RP,
      ...held.registration,
      name: "Desk phone",
    }),
  ]),
  scene(keyed, ({ shopId }, held) => {
    const binding = bindingFor(shopId, held);
    return [
      call(listAccountPasskeys, held.accountId, shopId),
      call(renameAccountPasskey, binding, held.keyId, "Office key"),
      call(revokeAccountPasskey, binding, held.keyId),
    ];
  }),
  scene(steppingUp, ({ shopId }, held) => [
    call(verifyPasskeyStepUp, bindingFor(shopId, held), {
      purpose: "money",
      rp: RP,
      ...held.assertion,
    }),
  ]),
  scene(signedIn, ({ shopId }, held) => [
    call(
      finishFirstFactor,
      {
        id: held.accountId,
        personId: held.personId,
        shopId,
        shopSlug: "blue-mantis",
        name: "Signed In Owner",
        email: "signed.in.owner@example.com",
        roles: ["owner"],
      },
      true,
      async () => "session",
    ),
  ]),
];
