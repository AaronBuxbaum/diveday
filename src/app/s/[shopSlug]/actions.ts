"use server";

import { after } from "next/server";
import { z } from "zod";
import { askAnytime } from "@/db/bookings/interest-anytime";
import { getDb } from "@/db/client";
import { getShopBySlug } from "@/db/shop-setup/shops";
import { sendFindMyBookingLinks } from "@/features/bookings/find-my-booking";
import { recovered } from "@/features/platform/action-failure";
import { blankAsAbsent, parseForm } from "@/features/platform/form-parse";
import { defineTokenAnswer, publicDoor } from "@/features/platform/token-action";
import { requestTranslator } from "@/i18n/request";
import {
  declarationWithinPersonBudget,
  diveDeclarationInput,
  diveDeclarationSchema,
  toDiveDeclaration,
} from "@/lib/certifications/dive-declaration";
import { publicAppUrl } from "@/lib/messages/notifications";
import { toEmail } from "@/lib/people/email";
import { diverNameSchema, diverPhoneSchema, emailSchema } from "@/lib/people/person-fields";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { isValidCalendarDate } from "@/lib/time/calendar-date";

const joinSchema = z.object({
  // Shared diver person-field bounds (src/lib/people/person-fields.ts).
  fullName: diverNameSchema,
  email: emailSchema,
  phone: blankAsAbsent(diverPhoneSchema),
  // A real day, or nothing: a picker-less browser posts whatever was typed.
  availableFrom: blankAsAbsent(z.string().refine(isValidCalendarDate)),
  availableUntil: blankAsAbsent(z.string().refine(isValidCalendarDate)),
});

export type LastMinuteListFormState = { error?: string; success?: boolean };

/**
 * Public, shop-wide opt-in: "tell me about last-minute deals" — distinct from the per-trip wait
 * list (docs ADR 20260727-last-minute-fill-promos).
 */
export const askAnytimeAction = defineTokenAnswer({
  door: publicDoor(z.string(), {
    limits: [
      { bucket: "last-minute-list", config: RATE_LIMITS.lastMinuteListJoin, per: "address" },
    ],
    limited: async () => ({ error: (await requestTranslator()).t("common.rateLimited") }),
  }),
  takes: "state",
  run: async (shopSlug, _input, { form: formData }): Promise<LastMinuteListFormState> => {
    // Resolved here, not passed back as a code: this state reaches LastMinuteListForm.tsx straight
    // off `useActionState`, with no Server Component render in between to translate it first.
    const { t } = await requestTranslator();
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
      // Recorded against the resolved person as a self-declared pending card, and shown to staff
      // before a blast goes out — never used to filter one
      // (src/db/certifications/self-declared-cards.ts).
      declaration: await declarationWithinPersonBudget(
        declaration.success ? toDiveDeclaration(declaration.data) : undefined,
        { shopId: shop.id, email: parsed.data.email },
      ),
    });
    return { success: true };
  },
});

const findMyBookingSchema = z.object({ email: emailSchema });

export type FindMyBookingFormState = { success?: boolean };

/**
 * "Can't find your link?" — the public way back into a booking whose confirmation never arrived.
 *
 * **The response never varies with whether the address has a booking**: an anonymous
 * capability-minting endpoint that answered differently would be an account-enumeration oracle, so
 * a well-formed email always does the same fixed work and the mail goes out `after()` the response.
 * The door spends only the per-IP limiter; the per-inbox one lives in `sendFindMyBookingLinks`, so
 * a stranger who knows an address cannot drain that diver's recovery budget.
 */
export const requestFindMyBookingAction = defineTokenAnswer({
  door: publicDoor(z.string(), {
    limits: [
      { bucket: "find-my-booking-ip", config: RATE_LIMITS.findMyBookingByIp, per: "address" },
    ],
    limited: ({ bound, form }) => answerFindMyBooking(bound, form, { send: false }),
  }),
  takes: "state",
  run: (shopSlug, _input, { form }) => answerFindMyBooking(shopSlug, form, { send: true }),
});

async function answerFindMyBooking(
  shopSlug: string,
  formData: FormData,
  { send }: { send: boolean },
): Promise<FindMyBookingFormState> {
  const parsed = parseForm(findMyBookingSchema, formData);
  if (!parsed.ok) return { success: true };
  const email = toEmail(parsed.data.email);

  const dbi = await getDb();
  const shop = await getShopBySlug(dbi, shopSlug);
  const origin = publicAppUrl();

  // Always scheduled, matched or not, throttled or not — only what happens
  // inside varies, and that happens after the response is already sent.
  after(async () => {
    if (!send || !shop || !origin) return;
    await recovered({ action: "find_my_booking_links", shopId: shop.id }, undefined, () =>
      sendFindMyBookingLinks(dbi, { shopId: shop.id, email, origin }),
    );
  });
  return { success: true };
}
