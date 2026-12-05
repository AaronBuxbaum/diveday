import { cookies } from "next/headers";
import { z } from "zod";
import type { AppDb, getDb } from "@/db/client";
import { type CheckoutPromo, startBookingCheckout } from "@/db/money/checkouts";
import { consumeBookingHandoff } from "@/features/bookings/booking-handoff";
import { BUDDY_COOKIE, buddyReferralFromCookie } from "@/features/bookings/buddy-links";
import { recordBuddyReferral, resolveBuddyReferral } from "@/features/bookings/buddy-referrals";
import { formValue, trimmedText } from "@/features/platform/form-parse";
import { sentry } from "@/features/platform/sentry-server";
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

/**
 * The page a redirect lands on: the trip page, or — when the action was called
 * from inside the frame — the framed trip page, so a book, wait-list or pay
 * transition never drops the diver out of the compact surface.
 */
export function tripPagePath({ shopSlug, tripId, embed }: TripRef): string {
  return embed ? embedTripPath(shopSlug, tripId) : publicTripPath(shopSlug, tripId);
}

export const bookSchema = z.object({
  // Shared diver person-field bounds (src/lib/people/person-fields.ts).
  fullName: diverNameSchema,
  email: diverEmailSchema,
  phone: diverPhoneSchema.optional(),
});

/**
 * Every field the booking form posts, each read the way `FormData.get` read
 * it, so this action still measures each box itself and points at the one
 * that is wrong. The party's own fields are numbered (`fullName-0`,
 * `gear-1-Mask`, `nitrox-2`), so they ride the catch-all.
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
 * One step that runs after the seats are committed. A throw is reported and
 * swallowed, so the diver reaches the confirmation of a seat that is already
 * theirs instead of an error page that invites a second booking.
 */
export async function afterCommit<T>(step: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (error) {
    await sentry.captureException(error, { tags: { booking_step: step } });
    return undefined;
  }
}

/**
 * The door remembers who opened it (ADR 20260906-before-you-ask, decision 3):
 * the handoff this page was opened through is single-use, and the booking is
 * its one use. A stale or forged value is a no-op.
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
 * **The buddy seat** (ADR 20260908-one-hand, decision 6, lever W): record which
 * diver's recap link brought this one, when one did.
 *
 * Read from the cookie the edge set, never from a hidden field — the same
 * argument the partner referral makes one function up: a form value is
 * something the page can set, and this is a fact about how the visitor arrived.
 * Matched against this shop before it is resolved, so a diver carrying another
 * shop's link books exactly as an unreferred one does.
 *
 * Never throws. A seat is a seat whether or not the shop gets to count where it
 * came from.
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
    /**
     * The same path a diver who never paid would have landed on — relative, and
     * possibly carrying its own query (`?booked=1`, or `?booking=…` on the framed page).
     * Paying is a detour, not a different destination: passing the decided
     * landing in rather than rebuilding it here is what stops the two from
     * drifting apart the next time either one moves.
     */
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
  // The hosted Stripe line's words come from the diver's bundle, not from
  // `src/db` (docs ADR 20260731-domain-layer-copy-leaks). Both callers of this
  // helper are diver-initiated requests, so the negotiated request locale is
  // the language the diver is reading the page in right now.
  const t = diverTranslator(await requestLocale());
  const outcome = await startBookingCheckout(dbi, {
    shopId: input.shopId,
    tripId: input.tripId,
    bookingIds: input.bookingIds,
    customerEmail: input.customerEmail,
    successUrl: returnBase,
    // `&` or `?` depending on what the landing already carries — every live
    // landing has a query today, but a fallback one may not, and a malformed
    // `…/trips/x&pay=cancelled` would return the diver to a 404 at exactly the
    // moment they backed out of paying. `/ready` reads this shape already.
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
