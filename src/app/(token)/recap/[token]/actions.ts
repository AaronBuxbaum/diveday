"use server";

import { z } from "zod";
import { getDb } from "@/db/client";
import { getTipCurrencyForBooking, startTipCheckout, tipBoundsCents } from "@/db/money/tips";
import { recordDiverOwnLocaleForBooking } from "@/db/people/people";
import {
  isRecapOpen,
  parseRecapPulseCategories,
  submitRecapPulse,
  unshareRecapPhoto,
} from "@/features/after-the-dive/recap";
import { submitTripReview } from "@/features/after-the-dive/reviews";
import { parseForm } from "@/features/platform/form-parse";
import { defineTokenAction, go, linkDoor } from "@/features/platform/token-action";
import { diverTranslator } from "@/i18n/messages";
import { requestFirstHandLocale, requestLocale } from "@/i18n/request";
import { parseReviewRating } from "@/lib/after-the-dive/reviews";
import { publicAppUrl } from "@/lib/messages/notifications";
import { majorToMinor } from "@/lib/money/money";
import { readTypedMoney } from "@/lib/people/forgiving-fields";
import { RATE_LIMITS } from "@/lib/platform/rate-limit";
import { uploadRecapPhotos } from "./photo-upload";
import { recapDoor } from "./recap-door";

/** A review: the rating is narrowed by `parseReviewRating`, the comment by the writer. */
const reviewForm = z.object({
  rating: z.string().optional(),
  comment: z.string().default(""),
  // The optional thanks to one crew member: a menu choice, never a person id.
  crewThanksChoice: z.string().default(""),
  crewThanks: z.string().default(""),
});
/** A pulse's note; its categories are read with `getAll` below. */
const pulseNoteForm = z.object({ note: z.string().default("") });

/** "Stop sharing": the one photo id; the booking is the token's, never the form's. */
const unshareForm = z.object({ photoId: z.uuid() });

/** The tip form: a preset radio, and an "Other" box that wins when filled. */
const tipForm = z.object({
  customAmount: z.string().default(""),
  amount: z.string().optional(),
});

/**
 * A diver attaches one or more photos to their own recap from the recap link
 * (`uploadRecapPhotos` holds the gate). **Never shared with the boat from
 * here** (security review of layer r5-4, F3): this link is signed for 180
 * days, cannot be revoked and is written to be forwarded, so a posted share
 * tick is ignored and the photos stay on this diver's recap. Sharing goes
 * through the diver's own readiness link (`ready/[token]/recap-photo-actions.ts`).
 */
export const uploadRecapPhotoAction = defineTokenAction({
  door: linkDoor,
  run: async (token, _input, { form }) => uploadRecapPhotos(token, form, { shareWithBoat: false }),
});

/**
 * **A diver takes a photo they shared back from the boat** (ADR 20261016-shared-boat-photos,
 * Consequences). The photo stays on their own
 * recap and leaves every other seat's.
 *
 * The signed recap token is the only credential and names the booking; the
 * form names only the photo, and `unshareRecapPhoto` clears it only when that
 * booking uploaded it, so a crafted post naming another diver's photo changes
 * nothing. The `/ready` after-state binds this same action to a recap token
 * minted for its booking. Withdrawing is the safe direction, so unlike sharing
 * it is allowed through the forwardable recap link, and it is not refused for
 * a recap that is no longer open.
 *
 * Rate-limited by IP before the token is verified (CR-013), then per booking.
 */
export const unshareRecapPhotoAction = defineTokenAction({
  door: recapDoor(
    "unshare",
    { byIp: RATE_LIMITS.recapUnshareByIp, byBooking: RATE_LIMITS.recapUnshareByToken },
    "photo=error",
  ),
  run: async ({ bookingId, back }, _input, { form }) => {
    const parsed = parseForm(unshareForm, form);
    if (!parsed.ok) return go(`${back}?photo=error`);

    const outcome = await unshareRecapPhoto(await getDb(), {
      bookingId,
      photoId: parsed.data.photoId,
    }).catch(() => null);
    if (!outcome?.ok) return go(`${back}?photo=error`);
    return go(`${back}?photo=unshared`, { revalidate: [back] });
  },
});

/**
 * A diver leaves a tip from their own recap. Same authorization shape as the
 * photo upload above — the signed token is the only credential, and
 * `startTipCheckout` derives shop identity from the booking it resolves to,
 * never from anything the form itself supplies (docs ADR
 * 20260726-post-trip-tipping).
 */
export const startTipAction = defineTokenAction({
  door: recapDoor(
    "tip",
    { byIp: RATE_LIMITS.tipStart, byBooking: RATE_LIMITS.tipStart },
    "tip=error",
  ),
  run: async ({ bookingId, back }, _input, { form }) => {
    // A typed "Other" amount wins over a preset radio when both are present —
    // the two fields are named separately (rather than sharing "amount") so a
    // custom value can never be shadowed by whichever preset happens to be
    // checked in DOM order.
    //
    // A form that is not two strings reads as no amount at all, which the bounds
    // check below refuses as `invalid` — exactly where a non-number lands.
    const parsed = parseForm(tipForm, form);
    const typedText = parsed.ok
      ? parsed.data.customAmount.trim() || (parsed.data.amount ?? "")
      : "";

    const db = await getDb();
    if (!(await isRecapOpen(db, bookingId))) return go(`${back}?tip=error`);
    // The diver types a major-unit amount ("20"); what gets charged is an integer
    // count of the *shop currency's* minor unit. The conversion is the currency's
    // own, never a literal 100 — a ¥ tip of 20 is 20, not 2000 (docs ADR
    // 20260731-shop-currency). The currency comes from the booking, never from
    // the form. `startTipCheckout` re-derives and re-checks both, so a caller
    // that skipped this can't push an out-of-bounds amount through.
    const currency = await getTipCurrencyForBooking(db, bookingId);
    if (!currency) return go(`${back}?tip=error`);
    // "12,5" is twelve and a half in a Spanish-speaking diver's keyboard; the
    // forgiving reader takes either separator and refuses anything else.
    const typed = readTypedMoney(typedText, currency, await requestLocale());
    const amountCents = typed ? majorToMinor(Number(typed.canonical), currency) : Number.NaN;
    const { minCents, maxCents } = tipBoundsCents(currency);
    if (!Number.isFinite(amountCents) || amountCents < minCents || amountCents > maxCents) {
      return go(`${back}?tip=invalid`);
    }

    const origin = publicAppUrl();
    if (!origin) return go(`${back}?tip=error`);

    const t = diverTranslator(await requestLocale());
    const outcome = await startTipCheckout(db, {
      bookingId,
      amountCents,
      successUrl: `${origin}${back}?tip=paid`,
      cancelUrl: `${origin}${back}?tip=cancelled`,
      // The words on the hosted Stripe line come from the diver's bundle, not
      // from `src/db` (docs ADR 20260731-domain-layer-copy-leaks).
      lineDescription: t("checkoutLine.tip"),
    }).catch(() => null);
    if (!outcome?.ok) return go(`${back}?tip=error`);
    return go(outcome.checkoutUrl);
  },
});

/**
 * A diver rates the day they actually dived. The credential is the signed
 * recap token already in the URL — it resolves to the booking, and shop, trip,
 * and person are all derived from that row rather than accepted from the form.
 * That is what makes these reviews verified: there is no way to leave one
 * without having been on the boat (docs ADR 20260729-verified-diver-reviews).
 *
 * Rate-limited by IP before the token is verified, so this also throttles
 * brute-force token guessing rather than only abuse of a known-good link
 * (CR-013, same shape as the photo upload above).
 */
export const submitReviewAction = defineTokenAction({
  door: recapDoor(
    "review",
    { byIp: RATE_LIMITS.reviewSubmitByIp, byBooking: RATE_LIMITS.reviewSubmitByToken },
    "review=error",
  ),
  run: async ({ bookingId, back }, _input, { form }) => {
    const review = parseForm(reviewForm, form);
    if (!review.ok) return go(`${back}?review=error`);
    const rating = parseReviewRating(review.data.rating ?? null);
    if (rating === null) return go(`${back}?review=error`);
    if (!(await isRecapOpen(await getDb(), bookingId))) return go(`${back}?review=did_not_dive`);

    // Same first-hand signal as the photo upload above (docs ADR
    // 20260731-per-person-notification-locale) — the diver wrote this review
    // themselves, on their own device, through their own link.
    await recordDiverOwnLocaleForBooking(await getDb(), {
      bookingId,
      locale: await requestFirstHandLocale(),
    });

    const outcome = await submitTripReview(await getDb(), {
      bookingId,
      rating,
      comment: review.data.comment,
      crewThanks: { choice: review.data.crewThanksChoice, text: review.data.crewThanks },
    }).catch(() => null);
    // A no-show/cancelled booking gets its own notice: there was no dive to rate, and repeating
    // the same rating would never fix it.
    if (outcome?.ok === false && outcome.reason === "did_not_dive") {
      return go(`${back}?review=did_not_dive`);
    }
    if (!outcome?.ok) return go(`${back}?review=error`);

    return go(`${back}?review=${outcome.published ? "published" : "pending"}`, {
      revalidate: [back],
    });
  },
});

/**
 * **A diver tells the shop, and only the shop, what to fix**.
 *
 * Same authorization shape as the review above and for the same reasons: the
 * signed recap token is the only credential, it resolves to a booking, and
 * `submitRecapPulse` derives shop, trip and person from that row rather than
 * accepting any of them from the form. A crafted post naming another shop's
 * trip changes nothing, because nothing in the form is read as identity.
 *
 * Rate-limited by IP **before** the token is verified, so this throttles
 * brute-force token guessing rather than only abuse of a known-good link
 * (CR-013), then per booking.
 *
 * An empty `category` list is the withdrawal — the "Take it back" control posts
 * a form with no checkboxes in it at all (`RecapPulse`), which is why there is
 * no separate intent field to forge.
 */
export const submitRecapPulseAction = defineTokenAction({
  door: recapDoor(
    "pulse",
    { byIp: RATE_LIMITS.recapPulseByIp, byBooking: RATE_LIMITS.recapPulseByToken },
    "pulse=error",
  ),
  run: async ({ bookingId, back }, _input, { form }) => {
    // Narrowed against the enum here and again in the writer; anything else the
    // form carries is dropped rather than refused, so a stale tab posting a
    // retired code still saves the codes it got right.
    const categories = parseRecapPulseCategories(form.getAll("category"));
    const noteParse = parseForm(pulseNoteForm, form);
    if (!(await isRecapOpen(await getDb(), bookingId))) return go(`${back}?pulse=error`);

    // Same first-hand signal the review and the photo upload record (docs ADR
    // 20260731-per-person-notification-locale) — this diver, their own device,
    // their own link.
    await recordDiverOwnLocaleForBooking(await getDb(), {
      bookingId,
      locale: await requestFirstHandLocale(),
    });

    const outcome = await submitRecapPulse(await getDb(), {
      bookingId,
      categories,
      // A crafted multipart part that is a File reads as no note — the writer
      // trims and caps it, and stores null rather than an empty string.
      note: noteParse.ok ? noteParse.data.note : "",
    }).catch(() => null);
    // Each refusal keeps its own word. "That didn't send, try again" is untrue when the booking
    // never sailed or when nothing was chosen, and both would loop the diver.
    if (outcome?.ok === false) {
      const code =
        outcome.reason === "did_not_dive" || outcome.reason === "empty" ? outcome.reason : "error";
      return go(`${back}?pulse=${code}`);
    }
    if (!outcome?.ok) return go(`${back}?pulse=error`);

    return go(`${back}?pulse=${outcome.withdrawn ? "withdrawn" : "saved"}`, { revalidate: [back] });
  },
});
