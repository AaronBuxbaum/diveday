"use server";

import { cookies } from "next/headers";
import { z } from "zod";
import {
  disableTotp,
  getAccountSecurity,
  grantStepUp,
  refreshAccountRecoveryCodes,
  revokeAccountSession,
  revokeAllAccountSessions,
  verifyAccountSecondFactor,
} from "@/db/accounts/account-security";
import {
  authorizeFactorManagementPassword,
  beginProtectedTotpEnrollment,
  enableProtectedTotp,
} from "@/db/accounts/passkeys";
import { getAccountIdForPerson } from "@/db/accounts/user-accounts";
import { isStepUpPurpose, safeStepUpReturnPath } from "@/features/accounts/security-step-up";
import { parseForm, readForm, single, text } from "@/features/platform/form-parse";
import {
  type ActionContext,
  arrive,
  defineAction,
  land,
  reasonNotice,
} from "@/features/platform/server-action";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import { sealSecret, secretKeyFromEnvironment } from "@/lib/platform/secret-box";

const RECOVERY_CODES_COOKIE = "diveday_totp_recovery_codes";

/**
 * Bounds second-factor guessing at every door that accepts a code.
 *
 * The caller here already holds a session, so this is not the sign-in net --
 * it is what stops a stolen cookie grinding the million codes in a 30-second
 * window. `disableTotpAction` makes that urgent rather than theoretical: one
 * hit there clears the secret and every recovery hash, and nothing else stands
 * in front of it. Two dimensions so one attacker cannot fan out across
 * accounts, and both are spent before the code is looked at.
 */
async function secondFactorAttemptAllowed(accountId: string): Promise<boolean> {
  const ip = await clientIp();
  const [byAccount, byIp] = await Promise.all([
    checkRateLimit(rateLimitKey("second-factor", accountId), RATE_LIMITS.secondFactorByAccount),
    checkRateLimit(rateLimitKey("second-factor-ip", ip), RATE_LIMITS.secondFactorByIp),
  ]);
  return byAccount.allowed && byIp.allowed;
}

async function securityContext(ctx: ActionContext) {
  const accountId = await getAccountIdForPerson(ctx.db, ctx.personId);
  if (!accountId) arrive(land(ctx.path("me", "security"), "security-invalid"));
  return { db: ctx.db, session: ctx.session, accountId };
}

function factorBinding(
  accountId: string,
  session: Awaited<ReturnType<typeof securityContext>>["session"],
) {
  return session.user.sessionId
    ? {
        userAccountId: accountId,
        accountSessionId: session.user.sessionId,
        shopId: session.user.shopId,
      }
    : null;
}

export const verifyFactorManagementPasswordAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { db, accountId, session } = await securityContext(ctx);
    if (!(await secondFactorAttemptAllowed(accountId)))
      return land(ctx.path("me", "security"), "too-many-attempts");
    const binding = factorBinding(accountId, session);
    const password = formData.get("password");
    const accepted =
      binding &&
      typeof password === "string" &&
      password.length > 0 &&
      password.length <= 1000 &&
      (await authorizeFactorManagementPassword(db, binding, password));
    return land(
      ctx.path("me", "security"),
      reasonNotice(accepted ? "security-proof-verified" : "security-proof-invalid"),
    );
  },
});

export const beginTotpEnrollmentAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const _formData = ctx.form;
    const { db, accountId, session } = await securityContext(ctx);
    const binding = factorBinding(accountId, session);
    const started = binding ? await beginProtectedTotpEnrollment(db, binding) : null;
    if (!started || started.status === "proof_required")
      return land(ctx.path("me", "security"), "security-proof-required");
    if (started.status === "started") {
      const key = secretKeyFromEnvironment();
      if (key.status === "ok") {
        const cookieStore = await cookies();
        cookieStore.set(
          RECOVERY_CODES_COOKIE,
          sealSecret(JSON.stringify({ accountId, codes: started.recoveryCodes }), key.key),
          {
            httpOnly: true,
            maxAge: 10 * 60,
            path: "/",
            sameSite: "lax",
            secure: runtimeMode().secureCookies,
          },
        );
      }
    }
    return land(
      ctx.path("me", "security"),
      reasonNotice(started.status === "started" ? "enrollment-started" : "security-unavailable"),
    );
  },
});

/** A fresh authenticator code, the one thing enrolment accepts. */
const totpCodeForm = z.object({ code: single(z.string().regex(/^\d{6}$/)) });
/** An authenticator code or a recovery code, whichever the account holder typed. */
const secondFactorForm = z.object({ code: single(z.string().trim().min(6).max(32)) });
const sessionIdForm = z.object({ sessionId: single(z.string().uuid()) });
const stepUpForm = z.object({ purpose: text(), returnTo: text() });

function secondFactorCode(formData: FormData) {
  const parsed = parseForm(secondFactorForm, formData);
  return parsed.ok
    ? { success: true as const, data: parsed.data.code }
    : { success: false as const };
}

export const enableTotpAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { db, accountId, session } = await securityContext(ctx);
    if (!(await secondFactorAttemptAllowed(accountId))) {
      return land(ctx.path("me", "security"), "too-many-attempts");
    }
    const code = parseForm(totpCodeForm, formData);
    const binding = factorBinding(accountId, session);
    const result =
      code.ok && binding ? await enableProtectedTotp(db, binding, code.data.code) : null;
    if (result?.status === "proof_required")
      return land(ctx.path("me", "security"), "security-proof-required");
    const enabled = result?.status === "checked" && result.enabled;
    return land(
      ctx.path("me", "security"),
      reasonNotice(enabled ? "two-factor-enabled" : "code-invalid"),
    );
  },
});

export const disableTotpAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { db, accountId } = await securityContext(ctx);
    const security = await getAccountSecurity(db, accountId);
    if (security?.totpEnabledAt && !(await secondFactorAttemptAllowed(accountId))) {
      return land(ctx.path("me", "security"), "too-many-attempts");
    }
    const code = secondFactorCode(formData);
    const accepted =
      !security?.totpEnabledAt ||
      (code.success &&
        (await verifyAccountSecondFactor(db, accountId, code.data, { consumeTotpStep: false })));
    if (!accepted) return land(ctx.path("me", "security"), "code-invalid");
    await disableTotp(db, accountId);
    (await cookies()).delete(RECOVERY_CODES_COOKIE);
    return land(ctx.path("me", "security"), "two-factor-disabled");
  },
});

export const refreshRecoveryCodesAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { db, accountId } = await securityContext(ctx);
    if (!(await secondFactorAttemptAllowed(accountId))) {
      return land(ctx.path("me", "security"), "too-many-attempts");
    }
    const key = secretKeyFromEnvironment();
    if (key.status !== "ok") {
      return land(ctx.path("me", "security"), "security-unavailable");
    }
    const code = secondFactorCode(formData);
    if (!code.success) {
      return land(ctx.path("me", "security"), "code-invalid");
    }

    const result = await refreshAccountRecoveryCodes(db, accountId, code.data);
    if (!result.ok) {
      return land(
        ctx.path("me", "security"),
        reasonNotice(result.reason === "invalid" ? "code-invalid" : "security-unavailable"),
      );
    }

    const cookieStore = await cookies();
    cookieStore.set(
      RECOVERY_CODES_COOKIE,
      sealSecret(JSON.stringify({ accountId, codes: result.codes }), key.key),
      {
        httpOnly: true,
        maxAge: 10 * 60,
        path: "/",
        sameSite: "lax",
        secure: runtimeMode().secureCookies,
      },
    );
    return land(ctx.path("me", "security"));
  },
});

export const revokeSessionAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { db, accountId } = await securityContext(ctx);
    const sessionId = parseForm(sessionIdForm, formData);
    if (!sessionId.ok) return land(ctx.path("me", "security"), "security-invalid");
    await revokeAccountSession(db, accountId, sessionId.data.sessionId);
    return land(ctx.path("me", "security"), "session-revoked");
  },
});

export const revokeAllSessionsAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const _formData = ctx.form;
    const { db, accountId } = await securityContext(ctx);
    await revokeAllAccountSessions(db, accountId);
    return land("/sign-in?session=ended");
  },
});

export const verifyStepUpAction = defineAction({
  gate: "staff",
  run: async (ctx) => {
    const formData = ctx.form;
    const { db, accountId, session } = await securityContext(ctx);
    if (!(await secondFactorAttemptAllowed(accountId))) {
      return land(ctx.path("me", "security"), "too-many-attempts");
    }
    const stepUp = readForm(stepUpForm, formData);
    const purposeValue = stepUp.purpose;
    const returnTo = safeStepUpReturnPath(ctx.shopSlug, stepUp.returnTo);
    const code = secondFactorCode(formData);
    if (!isStepUpPurpose(purposeValue) || !returnTo || !code.success || !session.user.sessionId) {
      return land(ctx.path("me", "security"), "security-invalid");
    }
    const accepted = await verifyAccountSecondFactor(db, accountId, code.data, {
      consumeTotpStep: false,
      requireEnabled: true,
    });
    if (!accepted) {
      return land(ctx.path("me", "security"), "code-invalid", {
        extra: {
          purpose: purposeValue,
          returnTo,
        },
      });
    }
    const granted = await grantStepUp(db, {
      userAccountId: accountId,
      accountSessionId: session.user.sessionId,
      purpose: purposeValue,
    });
    if (!granted) {
      return land(ctx.path("me", "security"), "security-invalid");
    }
    return land(returnTo);
  },
});
