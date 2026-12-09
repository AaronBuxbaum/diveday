"use server";

import { after } from "next/server";
import { z } from "zod";
import { askAnytime } from "@/db/bookings/interests";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { sendFindMyBookingLinks } from "@/features/bookings/find-my-booking";
import { blankAsAbsent, parseForm } from "@/features/platform/form-parse";
import { defineTokenAnswer, publicDoor } from "@/features/platform/token-action";
import { diverTranslator } from "@/i18n/messages";
import { requestLocale } from "@/i18n/request";
import {
  declarationWithinPersonBudget,
  diveDeclarationInput,
  diveDeclarationSchema,
  toDiveDeclaration,
} from "@/lib/certifications/dive-declaration";
import { publicAppUrl } from "@/lib/messages/notifications";
import { diverEmailSchema, diverNameSchema, diverPhoneSchema } from "@/lib/people/person-fields";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { clientIp } from "@/lib/platform/request-ip";
import { isValidCalendarDate } from "@/lib/time/calendar-date";

const joinSchema = z.object({
  // Shared diver person-field bounds (src/lib/people/person-fields.ts).
  fullName: diverNameSchema,
  email: diverEmailSchema,
  phone: blankAsAbsent(diverPhoneSchema),
  // A real day, or nothing: a picker-less browser posts whatever was typed.
  availableFrom: blankAsAbsent(z.string().refine(isValidCalendarDate)),
  availableUntil: blankAsAbsent(z.string().refine(isValidCalendarDate)),
});

export type LastMinuteListFormState = { error?: string; success?: boolean };

/**
 * Public, shop-wide opt-in: "tell me about last-minute deals" — distinct from
 * the per-trip wait list (docs ADR 20260727-last-minute-fill-promos). Never
 * checks capacity or a specific trip; it's a standing preference a diver can
 * update anytime by submitting again.
 */
export const askAnytimeAction = defineTokenAnswer({
  door: publicDoor(z.string()),
  takes: "state",
  run: async (shopSlug, _input, { form: formData }): Promise<LastMinuteListFormState> => {
    // Resolved here, not passed back as a code: this state reaches
    // LastMinuteListForm.tsx straight off `useActionState`, with no Server
    // Component render in between to translate it first.
    const t = diverTranslator(await requestLocale());
    const ip = await clientIp();
    if (
      !(await checkRateLimit(rateLimitKey("last-minute-list", ip), RATE_LIMITS.lastMinuteListJoin))
        .allowed
    ) {
      return { error: t("common.rateLimited") };
    }

    const parsed = parseForm(joinSchema, formData);
    // Parsed apart from the identity fields on purpose: the "what can you dive?"
    // pair is optional, so a level code that fails validation is *not said* — it
    // must never be the reason a sign-up is refused (src/lib/certifications/dive-declaration.ts).
    const declaration = diveDeclarationSchema.safeParse(diveDeclarationInput(formData));
    if (!parsed.ok) return { error: t("lastMinute.errors.invalid") };
    if (
      parsed.data.availableFrom &&
      parsed.data.availableUntil &&
      parsed.data.availableFrom > parsed.data.availableUntil
    ) {
      return { error: t("lastMinute.errors.dateRange") };
    }

    const dbi = await getDb();
    const shop = await getShopBySlug(dbi, shopSlug);
    // A shop that switched the list off takes no new names, whatever an open
    // tab still shows (ADR 20261005-optional-shop-features).
    if (!shop?.lastMinuteListEnabled) return { error: t("lastMinute.errors.shopUnavailable") };

    await askAnytime(dbi, {
      shopId: shop.id,
      fullName: parsed.data.fullName,
      email: parsed.data.email,
      phone: parsed.data.phone,
      availableFrom: parsed.data.availableFrom,
      availableUntil: parsed.data.availableUntil,
      // Recorded against the resolved person as a self-declared pending card, and
      // shown to staff before a blast goes out — never used to filter one
      // (src/db/certifications/self-declared-cards.ts). Bounded per *subject* address rather
      // than per IP, which is the only key a rotating set of submitters cannot
      // clear; an exhausted budget drops the claim and lets the sign-up through.
      declaration: await declarationWithinPersonBudget(
        declaration.success ? toDiveDeclaration(declaration.data) : undefined,
        { shopId: shop.id, email: parsed.data.email },
      ),
    });
    return { success: true };
  },
});

const findMyBookingSchema = z.object({ email: diverEmailSchema });

export type FindMyBookingFormState = { success?: boolean };

/**
 * "Can't find your link?" — the public way back into a booking
 * whose confirmation never arrived. Every diver surface past the moment of
 * booking is a bearer token from an email (`/ready/[token]`,
 * `/waivers/[token]`, `/recap/[token]`, `/claim/[token]`); this re-issues one.
 *
 * **The response never varies with whether the address has a booking.**
 * Always the identical `{ success: true }`, on the identical code path,
 * whether the email matches or not — the same shape `requestPasswordReset`
 * (`forgot-password/actions.ts`) uses for the same reason: an anonymous
 * capability-minting endpoint that answered differently would be an
 * account-enumeration oracle. A well-formed email does the identical fixed
 * work — resolve the shop, check the per-IP limiter, schedule `after()` —
 * whether it is throttled, matches, or does not, so a throttled request is
 * not measurably cheaper than an allowed one. Only a malformed email short-circuits earlier, the
 * same shape
 * `requestPasswordReset` accepts: it costs no DB read either way, so it
 * leaks nothing about the database.
 *
 * **Only the per-IP limiter is checked here.** The per-*inbox*
 * (`findMyBookingByEmail`) limiter is checked inside `sendFindMyBookingLinks`
 * itself, once it has decided real work is pending — see that function's own
 * doc comment for why checking it here, unconditionally, would let anyone who
 * merely knows an address drain that diver's own recovery budget.
 *
 * The actual work — deciding which bookings exist and mailing them —
 * happens in `sendFindMyBookingLinks`, `after()`-deferred past the response
 * so a match is never measurably slower than a miss.
 */
export const requestFindMyBookingAction = defineTokenAnswer({
  door: publicDoor(z.string()),
  takes: "state",
  run: async (shopSlug, _input, { form: formData }): Promise<FindMyBookingFormState> => {
    const parsed = parseForm(findMyBookingSchema, formData);
    if (!parsed.ok) return { success: true };
    const email = parsed.data.email.trim().toLowerCase();

    const dbi = await getDb();
    const [shop, ip] = await Promise.all([getShopBySlug(dbi, shopSlug), clientIp()]);
    const origin = publicAppUrl();
    const byIp = await checkRateLimit(
      rateLimitKey("find-my-booking-ip", ip),
      RATE_LIMITS.findMyBookingByIp,
    );

    // Always scheduled, matched or not, throttled or not — only what happens
    // inside varies, and that happens after the response is already sent.
    after(() => {
      if (byIp.allowed && shop && origin) {
        sendFindMyBookingLinks(dbi, { shopId: shop.id, email, origin }).catch(() => {});
      }
    });
    return { success: true };
  },
});
