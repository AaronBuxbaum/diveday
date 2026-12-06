import { cookies } from "next/headers";
import { z } from "zod";
import type { AppDb, getDb } from "@/db/client";
import { type CheckoutPromo, startBookingCheckout } from "@/db/money/checkouts";
import { consumeBookingHandoff } from "@/features/bookings/booking-handoff";
import { BUDDY_COOKIE, buddyReferralFromCookie } from "@/features/bookings/buddy-links";
import { recordBuddyReferral, resolveBuddyReferral } from "@/features/bookings/buddy-referrals";
import { formValue, trimmedText } from "@/features/platform/form-parse";
import { diverTranslator } from "@/i18n/messages";
import { describeCheckoutLine } from "@/i18n/participant-labels";
import { requestLocale } from "@/i18n/request";
import { looksLikeBookingLinkToken } from "@/lib/bookings/booking-link-shape";
import { publicAppUrl } from "@/lib/messages/notifications";
import { diverEmailSchema, diverNameSchema, diverPhoneSchema } from "@/lib/people/person-fields";
import { log } from "@/lib/platform/log";
import { embedTripPath } from "@/lib/public-site/embed-routes";
import { publicTripPath } from "@/lib/public-site/public-routes";
import type { ErrorCode } from "../_components/types";
import type { TripRef } from "../actions";

export function returningDiverOptIn(formData: FormData, embed: boolean | undefined) {
  const optedIn = !embed && formData.get("rememberBooker") === "on";
  const token = formData.get("returningDiverDeviceToken");
  const rawGeneration = formData.get("returningDiverDeviceGeneration");
  const validGeneration =
    rawGeneration === ""
      ? null
      : typeof rawGeneration === "string" &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawGeneration)
        ? rawGeneration
        : undefined;
  const deviceToken =
    optedIn &&
    typeof token === "string" &&
    /^[A-Za-z0-9_-]{40,128}$/.test(token) &&
    validGeneration !== undefined
      ? token
      : null;
  const deviceGeneration = validGeneration ?? null;
  return { optedIn, deviceToken, deviceGeneration };
}

/** The trip page a redirect lands on, framed when the action was called from the frame. */
export function tripPagePath({ shopSlug, tripId, embed }: TripRef): string {
  return embed ? embedTripPath(shopSlug, tripId) : publicTripPath(shopSlug, tripId);
}

export const bookSchema = z.object({
  fullName: diverNameSchema,
  email: diverEmailSchema,
  phone: diverPhoneSchema.optional(),
});

/**
 * Every field the booking form posts, unvalidated, so the action measures each box itself and
 * points at the one that is wrong. Numbered party fields (`fullName-0`) ride the catch-all.
 */
export const bookingForm = z
  .object({
    partySize: formValue(),
    phone: trimmedText(),
    promoCode: trimmedText(),
    handoff: formValue(),
  })
  .catchall(formValue());

/**
 * The banner code for a booking `createBookingParty` refused. Anything not
 * named here is `unavailable`, which is deliberate for the refusals that
 * describe the person behind a typed email (see `ErrorCode`).
 */
export function bookingRefusalCode(reason: string): ErrorCode {
  const codes: Record<string, ErrorCode> = {
    trip_full: "full",
    course_unstaffed: "course-unavailable",
    course_ratio_full: "course-ratio-full",
    divers_full: "divers-full",
    participant_type_unavailable: "type-unavailable",
  };
  return Object.hasOwn(codes, reason) ? (codes[reason] as ErrorCode) : "unavailable";
}

/** A wait-list joiner's identity fields; the dive declaration is read apart. */
export const waitlistForm = z.object({
  "fullName-0": formValue(),
  "email-0": formValue(),
  partySize: formValue(),
});

/**
 * The handoff this page was opened through is single-use, and the booking is its use (ADR
 * 20260906-before-you-ask). A stale or forged value is a no-op.
 */
export async function consumeHandoffFromForm(
  dbi: AppDb,
  shopId: string,
  value: unknown,
): Promise<void> {
  if (looksLikeBookingLinkToken(value)) {
    await consumeBookingHandoff(dbi, { shopId, token: value });
  }
}

/**
 * **The buddy seat** (ADR 20260908-one-hand): record which diver's recap link brought this one.
 * Read from the edge's cookie, never a form field, and matched against this shop, so another
 * shop's link books as an unreferred visit. Never throws: a seat is a seat either way.
 */
export async function creditBuddyReferral(
  dbi: Awaited<ReturnType<typeof getDb>>,
  input: { shopId: string; shopSlug: string; bookingId: string },
): Promise<void> {
  try {
    const referralId = buddyReferralFromCookie(
      (await cookies()).get(BUDDY_COOKIE)?.value,
      input.shopSlug,
    );
    if (!referralId) return;
    const referredByBookingId = await resolveBuddyReferral(dbi, {
      shopId: input.shopId,
      referralId,
      bookingId: input.bookingId,
    });
    if (!referredByBookingId) return;
    await recordBuddyReferral(dbi, {
      shopId: input.shopId,
      bookingId: input.bookingId,
      referredByBookingId,
    });
  } catch (error) {
    log("booking.buddy_referral_failed", "error", {
      bookingId: input.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
  }
}

/**
 * The hosted payment page for these fresh bookings, or a null url when
 * pay-at-booking can't run — with `promoUsedUp` when the reason is a capped
 * code that has nothing left.
 */
export async function startCheckoutUrl(
  dbi: Awaited<ReturnType<typeof getDb>>,
  input: {
    shopId: string;
    tripId: string;
    bookingIds: string[];
    /** Where a diver who never paid lands; paying is a detour, not another destination. */
    landing: string;
    customerEmail: string;
    promotionCode?: string;
    tripPromo?: CheckoutPromo;
    shopPromo?: CheckoutPromo;
    /** Priced gear a diver chose at booking, threaded straight to `startBookingCheckout`. */
    gearLines?: Array<{ bookingId: string; description: string; amountCents: number }>;
  },
): Promise<{ url: string | null; promoUsedUp: boolean }> {
  const origin = publicAppUrl();
  if (!origin || !input.customerEmail) return { url: null, promoUsedUp: false };
  const returnBase = `${origin}${input.landing}`;
  // Stripe's line words come from the diver's bundle in the page's language (ADR
  // 20260731-domain-layer-copy-leaks).
  const t = diverTranslator(await requestLocale());
  const outcome = await startBookingCheckout(dbi, {
    shopId: input.shopId,
    tripId: input.tripId,
    bookingIds: input.bookingIds,
    customerEmail: input.customerEmail,
    successUrl: returnBase,
    // A fallback landing has no query, and a malformed one would 404 the diver who backed out.
    cancelUrl: `${returnBase}${returnBase.includes("?") ? "&" : "?"}pay=cancelled`,
    promotionCode: input.promotionCode,
    tripPromo: input.tripPromo,
    shopPromo: input.shopPromo,
    gearLines: input.gearLines,
    describeLine: (parts) => describeCheckoutLine(t, parts),
  }).catch(() => null);
  return {
    url: outcome?.ok ? (outcome.checkout.checkoutUrl ?? null) : null,
    promoUsedUp: outcome?.ok === false && outcome.reason === "promo_used_up",
  };
}
