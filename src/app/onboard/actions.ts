"use server";

import { APIError } from "better-auth/api";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";
import { issueAccountToken } from "@/db/accounts/account-tokens";
import { getAuth } from "@/db/accounts/auth";
import { getDb } from "@/db/client";
import { sendNotification } from "@/db/messages/notifications";
import { recovered } from "@/features/platform/action-failure";
import { readForm } from "@/features/platform/form-parse";
import { definePublicAction } from "@/features/platform/public-action";
import { go, type TokenLanding } from "@/features/platform/token-action";
import { createFirstDay, parseFirstDayFields } from "@/features/shop-setup/first-day";
import { createSignedUpShop, type ShopSignupOutcome } from "@/features/shop-setup/shop-signup";
import { DEFAULT_DIVER_LOCALE, toDiverLocale } from "@/i18n/settings";
import { staffTranslator } from "@/i18n/staff-messages";
import { verifyAccountLinkPath } from "@/lib/accounts/account-tokens";
import { isDemoAccountEmail } from "@/lib/demo/demo-identity";
import { publicAppUrl } from "@/lib/messages/notifications";
import { toEmail } from "@/lib/people/email";
import { log } from "@/lib/platform/log";
import { alertRecipient } from "@/lib/platform/platform-mail";
import { RATE_LIMIT_MESSAGE, RATE_LIMITS } from "@/lib/platform/rate-limit";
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
 * The fields read before the schema is: the setup link, judged by its shape, the two first-day
 * fields, judged by `parseFirstDayFields`, and the ones a bounce echoes.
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

const PRESERVED_FIELDS = ["shopName", "shopSlug", "timezone", "ownerName"] as const;

function readEnvelope(form: FormData) {
  const raw = readForm(onboardEnvelope, form);
  return {
    raw,
    setupToken: raw[SETUP_LINK_PARAM],
    // The form's two optional first-day fields, judged by the one module that judges them: a bounded
    // name and an `HH:MM`. A refusal on the password must not cost a shop the boat it typed, so these
    // ride the bounce like every other non-secret field — but a bounce writes a `Location:` header,
    // and the raw value is whatever a crafted POST put there, so only the parsed value rides.
    firstDay: parseFirstDayFields({ boat: raw.boat, departure: raw.departure }),
  };
}

async function backToForm(form: FormData, message: string): Promise<TokenLanding> {
  const { raw, setupToken, firstDay } = readEnvelope(form);
  // Without a link there is no form to go back to, and nothing to echo.
  if (!isSetupLinkTokenShape(setupToken)) return go("/onboard");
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
  return go(`/onboard?${params.toString()}`);
}

export const onboardAction = definePublicAction({
  input: onboardSchema,
  // `onboardSchema`'s `.min()`/`.regex()`/`.refine()` messages are codes,
  // not sentences (src/lib/shop-setup/onboarding.ts) — Zod wants a message at
  // schema-definition time, before any request-scoped locale is known.
  invalid: ({ form, messages }) => backToForm(form, messages[0] || "invalid_input"),
  limits: [{ bucket: "onboard", config: RATE_LIMITS.onboard, per: "address" }],
  limited: ({ form }) => backToForm(form, RATE_LIMIT_MESSAGE),
  run: async (input, { form }) => {
    const { shopName, shopSlug, timezone, ownerName, ownerEmail, ownerPassword } = input;
    const { setupToken, firstDay } = readEnvelope(form);
    // **The door is shut unless an open setup link came with the form** (ADR
    // 20261009-single-use-setup-links).
    if (!isSetupLinkTokenShape(setupToken)) return go("/onboard");

    // The reserved demo namespace is off limits to a real account. ADR
    // 20260803-demo-bypass-containment requires that no real shop's account is in `*.demo.invalid`.
    // Without it, an insider or a bad migration could set `is_demo` on a tenant that already holds
    // such an account, and `DEMO_BYPASS_PASSWORD` would then open a real tenant.
    if (isDemoAccountEmail(ownerEmail)) return await backToForm(form, "email_reserved");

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
      // Never surface a raw exception to an unauthenticated visitor — it can carry internal detail (a
      // DB driver error, a stack fragment).
      log("onboard.create_shop_failed", "error", {
        errorCode: err instanceof Error ? err.name : "unknown_error",
      });
      return await backToForm(form, "create_failed");
    }
    if (!outcome.ok) return await backToForm(form, outcome.reason);
    const createdShop = outcome.shop;
    const newAccountId = outcome.accountId;
    const newShopId = createdShop.id;
    const newShopLocale = createdShop.defaultLocale;

    // The first day, if the form was given one: a real hull and a real departure on tomorrow's board,
    // through the schedule's own create path, so the shop's first Today has a boat on it rather than
    // an empty line.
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

      // The founder alert needs no link, so it doesn't wait on APP_HOST being configured the way the
      // owner-facing mail below does.
      after(async () => {
        try {
          await sendNotification(await getDb(), {
            kind: "operator_alert",
            event: "new_account",
            userAccountId: accountId,
            shopId,
            to: alertRecipient(),
            ownerName,
            ownerEmail: toEmail(ownerEmail),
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
          await recovered("welcome_email", null, () =>
            sendNotification(db, {
              kind: "welcome",
              userAccountId: accountId,
              shopId,
              to: toEmail(ownerEmail),
              locale,
              ownerName,
              shopName,
              signInUrl: new URL("/sign-in", `${origin}/`).toString(),
            }),
          );
          if (issued) {
            await recovered("address_confirmation_email", null, () =>
              sendNotification(db, {
                kind: "address_confirmation",
                purpose: "account",
                userAccountId: accountId,
                tokenId: issued.tokenId,
                shopId,
                to: toEmail(ownerEmail),
                locale,
                ownerName,
                confirmUrl: new URL(verifyAccountLinkPath(issued.token), `${origin}/`).toString(),
                expiresAt: issued.expiresAt,
                timezone,
              }),
            );
          }
        });
      }
    }

    // 3. Sign in the new owner and redirect to dashboard
    let pendingSignIn = false;
    try {
      const auth = await getAuth();
      const signedIn = await auth.api.signInDiveDayCredentials({
        body: { email: toEmail(ownerEmail), password: ownerPassword },
        headers: await headers(),
      });
      pendingSignIn = signedIn.pending;
    } catch (error) {
      if (error instanceof APIError) {
        return await backToForm(form, "signin_failed");
      }
      throw error;
    }
    if (pendingSignIn) return go("/sign-in?error=two-factor");
    // The link is spent; a bounce cookie still holding it has nothing left to open.
    (await cookies()).delete(SETUP_LINK_COOKIE);
    return go(`/shop/${shopSlug}`);
  },
});
