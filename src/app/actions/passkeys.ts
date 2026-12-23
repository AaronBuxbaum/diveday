"use server";

import { APIError } from "better-auth/api";
import { refresh } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getAuth } from "@/db/accounts/auth";
import {
  beginPasskeyAuthentication,
  beginPasskeyRegistration,
  registerAccountPasskey,
  renameAccountPasskey,
  revokeAccountPasskey,
  verifyPasskeyStepUp,
} from "@/db/accounts/passkeys";
import { getDb } from "@/db/client";
import { isStepUpPurpose, safeStepUpReturnPath } from "@/features/accounts/security-step-up";
import { recordActionFailure } from "@/features/platform/action-failure";
import { definePublicAnswer } from "@/features/platform/public-action";
import { type ActionContext, defineAnswer } from "@/features/platform/server-action";
import {
  type PasskeyCeremony,
  passkeyAssertionSchema,
  passkeyCookie,
  passkeyRegistrationSchema,
  passkeyRelyingParty,
} from "@/lib/accounts/passkeys";
import {
  readPendingHandle,
  signInOrigins,
  trustedSignInOrigin,
} from "@/lib/accounts/pending-sign-in";
import { APP_ORIGIN, publicAppUrl } from "@/lib/messages/notifications";
import { liveEnvironment } from "@/lib/platform/env";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import { shopPath } from "@/lib/platform/staff-notices";

const SIGN_IN_LIMIT = { bucket: "passkey", config: RATE_LIMITS.signInByIp } as const;

async function ceremonyContext(ceremony: PasskeyCeremony) {
  const { allowed } = await checkRateLimit(
    rateLimitKey(SIGN_IN_LIMIT.bucket, await clientIp()),
    SIGN_IN_LIMIT.config,
  );
  return allowed ? trustedCeremony(ceremony) : null;
}

async function trustedCeremony(ceremony: PasskeyCeremony) {
  const requestHeaders = await headers();
  const origins = signInOrigins(publicAppUrl() ?? APP_ORIGIN, liveEnvironment());
  const rp = passkeyRelyingParty(origins, requestHeaders.get("origin"));
  if (!rp || !trustedSignInOrigin(requestHeaders, false, origins)) return null;
  const cookie = passkeyCookie(ceremony, runtimeMode().secureSessionCookies);
  return { db: await getDb(), rp, cookie, handle: readPendingHandle(requestHeaders, cookie.name) };
}

function staffBinding({ session }: ActionContext) {
  const { userAccountId, sessionId, shopId } = session.user;
  return userAccountId && sessionId ? { userAccountId, accountSessionId: sessionId, shopId } : null;
}

export const beginPasskeySignInAction = definePublicAnswer({
  takes: "args",
  input: z.tuple([]),
  invalid: () => null,
  limits: [{ ...SIGN_IN_LIMIT, per: "address" }],
  limited: () => null,
  run: async () => {
    const context = await trustedCeremony("sign-in");
    if (!context) return null;
    const result = await beginPasskeyAuthentication(context.db, context.rp, context.handle);
    (await cookies()).set(context.cookie.name, result.handle, context.cookie.attributes);
    return result.options;
  },
});

export const completePasskeySignInAction = definePublicAnswer({
  takes: "args",
  input: z.tuple([z.unknown()]),
  invalid: () => false,
  limits: "spent-by-auth-endpoint",
  run: async ([response]): Promise<boolean> => {
    const parsed = passkeyAssertionSchema.safeParse(response);
    if (!parsed.success) return false;
    let result: Awaited<
      ReturnType<Awaited<ReturnType<typeof getAuth>>["api"]["signInDiveDayPasskey"]>
    >;
    try {
      result = await (await getAuth()).api.signInDiveDayPasskey({
        body: { response: parsed.data },
        headers: await headers(),
      });
    } catch (error) {
      if (!(error instanceof APIError)) await recordActionFailure("passkey_sign_in", error);
      return false;
    }
    redirect(
      result.pending
        ? "/sign-in?error=two-factor"
        : result.shopSlug
          ? shopPath(result.shopSlug)
          : "/shop",
    );
  },
});

export const beginPasskeyRegistrationAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([]),
  run: async (ctx) => {
    const context = await ceremonyContext("register");
    const binding = staffBinding(ctx);
    if (!context || !binding) return null;
    const result = await beginPasskeyRegistration(context.db, binding, context.rp, context.handle);
    if (!result) return null;
    (await cookies()).set(context.cookie.name, result.handle, context.cookie.attributes);
    return result.options;
  },
});

export const completePasskeyRegistrationAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.unknown(), z.string()]),
  invalid: () => false,
  run: async (ctx, [response, name]) => {
    const context = await ceremonyContext("register");
    const binding = staffBinding(ctx);
    const parsed = passkeyRegistrationSchema.safeParse(response);
    if (!context || !binding || !parsed.success) return false;
    const accepted = await registerAccountPasskey(context.db, binding, {
      rp: context.rp,
      handle: context.handle,
      response: parsed.data,
      name,
    });
    (await cookies()).delete(context.cookie.name);
    if (accepted) refresh();
    return accepted;
  },
});

export const renamePasskeyAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.uuid(), z.string()]),
  invalid: () => false,
  run: async (ctx, [id, name]) => {
    const context = await ceremonyContext("register");
    const binding = staffBinding(ctx);
    if (!context || !binding) return false;
    const accepted = await renameAccountPasskey(context.db, binding, id, name);
    if (accepted) refresh();
    return accepted;
  },
});

export const deletePasskeyAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.uuid()]),
  invalid: () => false,
  run: async (ctx, [id]) => {
    const context = await ceremonyContext("register");
    const binding = staffBinding(ctx);
    if (!context || !binding) return false;
    const accepted = await revokeAccountPasskey(context.db, binding, id);
    if (accepted) refresh();
    return accepted;
  },
});

export const beginPasskeyStepUpAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.string()]),
  invalid: () => null,
  run: async (ctx, [purpose]) => {
    const context = await ceremonyContext("step-up");
    const binding = staffBinding(ctx);
    if (!context || !binding || !isStepUpPurpose(purpose)) return null;
    const result = await beginPasskeyAuthentication(
      context.db,
      context.rp,
      context.handle,
      binding,
      purpose,
    );
    (await cookies()).set(context.cookie.name, result.handle, context.cookie.attributes);
    return result.options;
  },
});

export const completePasskeyStepUpAction = defineAnswer({
  gate: "staff",
  takes: "args",
  input: z.tuple([z.string(), z.string(), z.unknown()]),
  invalid: () => false,
  run: async (ctx, [purpose, returnTo, response]) => {
    const context = await ceremonyContext("step-up");
    const binding = staffBinding(ctx);
    const target = safeStepUpReturnPath(ctx.shopSlug, returnTo);
    const parsed = passkeyAssertionSchema.safeParse(response);
    if (!context || !binding || !isStepUpPurpose(purpose) || !target || !parsed.success)
      return false;
    const accepted = await verifyPasskeyStepUp(context.db, binding, {
      purpose,
      rp: context.rp,
      handle: context.handle,
      response: parsed.data,
    });
    (await cookies()).delete(context.cookie.name);
    if (accepted) redirect(target);
    return false;
  },
});
