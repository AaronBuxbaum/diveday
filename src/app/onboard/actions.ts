"use server";

import { APIError } from "better-auth/api";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { issueAccountToken } from "@/db/accounts/account-tokens";
import { getDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { parseForm } from "@/features/platform/form-parse";
import { createFirstDay, parseFirstDayFields } from "@/features/shop-setup/first-day";
import { createSignedUpShop, type ShopSignupOutcome } from "@/features/shop-setup/shop-signup";
import { DEFAULT_DIVER_LOCALE, toDiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { verifyAccountLinkPath } from "@/lib/accounts/account-tokens";
import { getAuth } from "@/lib/accounts/auth";
import { isDemoAccountEmail } from "@/lib/demo/demo-identity";
import { publicAppUrl } from "@/lib/messages/notifications";
import { log } from "@/lib/platform/log";
import { alertRecipient } from "@/lib/platform/platform-mail";
import {
  checkRateLimit,
  RATE_LIMIT_MESSAGE,
  RATE_LIMITS,
  rateLimitKey,
} from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { runtimeMode } from "@/lib/platform/runtime-mode";
import { onboardSchema } from "@/lib/shop-setup/onboarding";
import {
  isSetupLinkTokenShape,
  SETUP_LINK_COOKIE,
  SETUP_LINK_COOKIE_MAX_AGE_S,
  SETUP_LINK_PARAM,
} from "@/lib/shop-setup/setup-links";
import { nowDate } from "@/lib/time/clock";

/**
 * The fields read before the schema is (issue #2233): the setup link, judged
 * by its shape, the two first-day fields, judged by `parseFirstDayFields`, and
 * the ones a bounce echoes. `unknown`, because each of those judges takes
 * whatever a crafted post put in the box and is the one place that decides;
 * this envelope never refuses.
 */
const onboardEnvelope = z.object({
  [SETUP_LINK_PARAM]: z.unknown().optional(),
  boat: z.unknown().optional(),
  departure: z.unknown().optional(),
  shopName: z.unknown().optional(),
  shopSlug: z.unknown().optional(),
  timezone: z.unknown().optional(),
  ownerName: z.unknown().optional(),
});

export async function onboardAction(formData: FormData) {
  // Non-secret fields only — never the password — echoed back so a bounce to
  // `?error=` doesn't wipe a form a shop owner just spent a minute filling in.
  // Not the address: a query string is written to request logs and history,
  // and the form refills it from the request the link was minted for.
  const PRESERVED_FIELDS = ["shopName", "shopSlug", "timezone", "ownerName"] as const;
  // **The door is shut unless an open setup link came with the form** (ADR
  // 20261009-single-use-setup-links). The page hides the form without one, but
  // the action is callable by anyone holding its id. This action does not spend
  // the link. `createSignedUpShop` does, atomically with creating the shop, in
  // one transaction. Here only the link's *shape* is judged: that decides
  // whether a bounce may carry it back, and a value that is not 43 base64url
  // characters never reaches a `Location:` header or the database. The page
  // re-reads whatever comes back and shows the form only for a link that is
  // still open.
  const envelope = parseForm(onboardEnvelope, formData);
  const raw: z.infer<typeof onboardEnvelope> = envelope.ok ? envelope.data : {};
  const setupToken = raw[SETUP_LINK_PARAM];
  const tokenShaped = isSetupLinkTokenShape(setupToken);
  // The form's two optional first-day fields, judged by the one module that
  // judges them: a bounded name and an `HH:MM`. Junk in either loses that
  // field and nothing else.
  //
  // **Parsed here rather than after the schema, because `backToForm` echoes
  // them.** A refusal on the password must not cost a shop the boat it typed,
  // so these ride the bounce like every other non-secret field — but a bounce
  // writes a `Location:` header, and the raw form value is whatever a crafted
  // POST put in the box. Echoing the *parsed* value means the header can only
  // ever carry a name inside `MAX_FIRST_DAY_NAME` and an `HH:MM`.
  const firstDay = parseFirstDayFields({
    boat: raw.boat,
    departure: raw.departure,
  });
  // Annotated so TypeScript treats the call as never-returning (control-flow
  // analysis only honours that on an explicitly typed const).
  const backToForm: (message: string) => Promise<never> = async (message) => {
    // Without a link there is no form to go back to, and nothing to echo.
    if (!tokenShaped) redirect("/onboard");
    // The token goes back in an HttpOnly cookie, never in the `Location:`
    // header, where every log and history entry the bounce passes would keep
    // it; the page reads it from there (`setupLinkDoor`).
    (await cookies()).set(SETUP_LINK_COOKIE, setupToken, {
      httpOnly: true,
      secure: runtimeMode().secureCookies,
      sameSite: "strict",
      path: "/onboard",
      maxAge: SETUP_LINK_COOKIE_MAX_AGE_S,
    });
    const params = new URLSearchParams({ error: message });
    for (const field of PRESERVED_FIELDS) {
      const value = raw[field];
      if (typeof value === "string" && value) params.set(field, value);
    }
    // `OnboardPage` reads these back under the same names the form posts.
    if (firstDay.boatName) params.set("boat", firstDay.boatName);
    if (firstDay.departure) params.set("departure", firstDay.departure);
    redirect(`/onboard?${params.toString()}`);
  };

  const ip = await clientIp();
  if (!(await checkRateLimit(rateLimitKey("onboard", ip), RATE_LIMITS.onboard)).allowed) {
    // A code, like every other `backToForm` call below — OnboardPage resolves
    // every code through ONBOARD_ERROR_MESSAGES into the visitor's own
    // language. No sentence leaves this action in any path.
    return await backToForm(RATE_LIMIT_MESSAGE);
  }

  // After the rate limit, so a submission without a link still spends one of
  // the five an hour. (The page itself answers a guess unmetered; 32 random
  // bytes are what make that moot, not this.)
  if (!tokenShaped) redirect("/onboard");

  const parsed = parseForm(onboardSchema, formData);

  if (!parsed.ok) {
    // `onboardSchema`'s `.min()`/`.regex()`/`.refine()` messages are codes,
    // not sentences (src/lib/shop-setup/onboarding.ts) — Zod wants a message at
    // schema-definition time, before any request-scoped locale is known.
    const firstError = parsed.messages[0] || "invalid_input";
    return await backToForm(firstError);
  }

  const { shopName, shopSlug, timezone, ownerName, ownerEmail, ownerPassword } = parsed.data;

  // The reserved demo namespace is off limits to a real account. ADR
  // 20260803-demo-bypass-containment requires that no real shop's account is in
  // `*.demo.invalid`. This refusal enforces it. Without it, an insider or a bad
  // migration could set `is_demo` on a tenant that already holds such an
  // account, and `DEMO_BYPASS_PASSWORD` would then open a real tenant.
  if (isDemoAccountEmail(ownerEmail)) return await backToForm("email_reserved");

  const db = await getDb();
  let outcome: ShopSignupOutcome;
  try {
    outcome = await createSignedUpShop(db, {
      setupToken,
      shopName,
      shopSlug,
      timezone,
      ownerName,
      ownerEmail,
      ownerPassword,
      // A new shop starts in the default language (shops.default_locale).
      firstChecklistLine: staffTranslator(DEFAULT_DIVER_LOCALE)(
        "settings.safetyChecklist.defaultLine",
      ),
    });
  } catch (err) {
    // Never surface a raw exception to an unauthenticated visitor — it can
    // carry internal detail (a DB driver error, a stack fragment). The real
    // cause goes to the server log, where the shop's technical owner can see
    // it; the visitor gets a generic, actionable message (CR-014).
    log("onboard.create_shop_failed", "error", {
      errorCode: err instanceof Error ? err.name : "unknown_error",
    });
    return await backToForm("create_failed");
  }
  // Outside the try: `backToForm` redirects, and a redirect is a throw the
  // catch above would otherwise turn into `create_failed`.
  if (!outcome.ok) return await backToForm(outcome.reason);
  const createdShop = outcome.shop;
  const newAccountId = outcome.accountId;
  const newShopId = createdShop.id;
  const newShopLocale = createdShop.defaultLocale;

  // The first day, if the form was given one: a real hull and a real departure on
  // tomorrow's board, through the schedule's own create path, so the shop's
  // first Today has a boat on it rather than an empty line.
  //
  // **Awaited, not deferred.** The owner is two seconds from looking at that
  // board, and `after()` runs once the response is on its way. **And never
  // fatal:** a failure here leaves a shop with no boat, which is a normal state
  // of a new shop and thirty seconds of work in the schedule builder; it must
  // not cost anybody the account they just created.
  if (createdShop && firstDay.boatName && firstDay.departure) {
    try {
      await createFirstDay(db, createdShop, {
        boatName: firstDay.boatName,
        departure: firstDay.departure,
        now: nowDate(),
      });
    } catch (error) {
      log("onboard.first_departure_failed", "error", {
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }

  // 2. Welcome + verify-email are best-effort — no working link exists
  // without a configured APP_HOST, and a failed send never blocks
  // onboarding either way (20260725-account-lifecycle-emails). Deferred with
  // after() rather than awaited: a slow or hanging Resend call must not risk
  // timing out the response the new owner is waiting on to reach their shop
  // (security review finding) — a real database write and network call have
  // no abort deadline otherwise.
  if (newAccountId && newShopId) {
    const accountId = newAccountId;
    const shopId = newShopId;
    const locale = toDiverLocale(newShopLocale);

    // The founder alert needs no link, so it doesn't wait on APP_HOST being
    // configured the way the owner-facing mail below does.
    //
    // try/catch, not a trailing `.catch()`: `getDb()` is awaited as an argument,
    // so a handle that failed to open rejects before any `.catch` is attached.
    // The try covers both halves.
    after(async () => {
      try {
        await sendNotification(await getDb(), {
          kind: "operator_alert",
          event: "new_account",
          userAccountId: accountId,
          shopId,
          to: alertRecipient(),
          ownerName,
          ownerEmail: ownerEmail.toLowerCase(),
          shopName,
          shopSlug,
          ...(createdShop.nameFlaggedAt ? { nameFlagged: true as const } : {}),
        });
      } catch (error) {
        log("onboard.new_account_alert_failed", "error", {
          errorCode: error instanceof Error ? error.name : "unknown_error",
        });
      }
    });

    const origin = publicAppUrl();
    if (origin) {
      after(async () => {
        const issued = await issueAccountToken(db, {
          userAccountId: accountId,
          purpose: "email_verification",
        }).catch((error: unknown) => {
          // Degrades to "welcome sent, verification never arrives" — say so,
          // or the only trace is a diver who cannot verify.
          log("onboard.verification_token_failed", "error", {
            errorCode: error instanceof Error ? error.name : "unknown_error",
          });
          return null;
        });
        await sendNotification(db, {
          kind: "welcome",
          userAccountId: accountId,
          shopId,
          to: ownerEmail.toLowerCase(),
          locale,
          ownerName,
          shopName,
          signInUrl: new URL("/sign-in", `${origin}/`).toString(),
        }).catch(() => ({ status: "failed" as const }));
        if (issued) {
          await sendNotification(db, {
            kind: "address_confirmation",
            purpose: "account",
            userAccountId: accountId,
            tokenId: issued.tokenId,
            shopId,
            to: ownerEmail.toLowerCase(),
            locale,
            ownerName,
            confirmUrl: new URL(verifyAccountLinkPath(issued.token), `${origin}/`).toString(),
            expiresAt: issued.expiresAt,
            timezone,
          }).catch(() => ({ status: "failed" as const }));
        }
      });
    }
  }

  // 3. Sign in the new owner and redirect to dashboard
  let pendingSignIn = false;
  try {
    const auth = await getAuth();
    const signedIn = await auth.api.signInDiveDayCredentials({
      body: { email: ownerEmail.toLowerCase(), password: ownerPassword },
      headers: await headers(),
    });
    pendingSignIn = signedIn.pending;
  } catch (error) {
    if (error instanceof APIError) {
      return await backToForm("signin_failed");
    }
    throw error;
  }
  if (pendingSignIn) redirect("/sign-in?error=two-factor");
  // The link is spent; a bounce cookie still holding it has nothing left to open.
  (await cookies()).delete(SETUP_LINK_COOKIE);
  redirect(`/shop/${shopSlug}`);
}
