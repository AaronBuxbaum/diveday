"use server";

import { z } from "zod";
import { addPartySeat, selfCancelBooking } from "@/db/bookings/bookings";
import { getDb } from "@/db/client";
import { recordMoveAsk } from "@/db/messages/inbound-messages";
import { startBalanceCheckout, startBookingCheckout } from "@/db/money/checkouts";
import { isLockWaitRefusal } from "@/db/platform/lock-bounds";
import { getShopById } from "@/db/shop-setup/shops";
import {
  planReadinessLinkRescue,
  type ReadinessLinkRescue,
  sendPlannedReadinessLink,
} from "@/features/boarding/readiness-link-rescue";
import { alertStaffToMoveAsk } from "@/features/bookings/move-ask-alerts";
import { strandedMoveAsk } from "@/features/bookings/move-offer";
import {
  settleReleasedPartySeats,
  settleSelfCancelledSeat,
} from "@/features/bookings/self-cancel-settle";
import { startPartySeatCheckout } from "@/features/money/party-seat-checkout";
import { recovered } from "@/features/platform/action-failure";
import { formValue, parseForm, readForm, single, text } from "@/features/platform/form-parse";
import { defineTokenAction, go, throttledLinkDoor } from "@/features/platform/token-action";
import { diverTranslator } from "@/i18n/messages";
import { describeCheckoutLine } from "@/i18n/participant-labels";
import { publicAppUrl, recipientLocale } from "@/lib/messages/notifications";
import { diverNameSchema } from "@/lib/people/person-fields";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";
import { checkRateLimit, RATE_LIMITS, rateLimitKey } from "@/lib/platform/rate-limit";
import { nowDate } from "@/lib/time/clock";
import { formatPlannedDateTimeTz } from "@/lib/time/format";
import { base, bounceTarget } from "./action-helpers";
import { readyDoor, readyWriteDoor, strandedMoveAskDoor, throttled } from "./ready-doors";

/**
 * Pay for the trip from the page. Abandonment already degrades safely — the
 * seat is held regardless — so a failure here just returns the diver to the
 * page with a gentle notice, never to an error.
 */
export const payFromReady = defineTokenAction({
  // The write door: the page draws no pay step on a held seat, and this refuses
  // the hand-made post: the address on the record may be the matched person's,
  // not the booker's, and Stripe would be handed it as the customer.
  door: readyWriteDoor,
  run: async (ctx, _input, _request) => {
    const { token } = ctx;
    const origin = publicAppUrl();
    const live = ctx.data.kind === "live" ? ctx.data : null;
    const customerEmail = live?.diver.email;
    const paysBalance = live !== null && live.payableBalanceCents !== null;
    if (!(live?.canPay || paysBalance) || !origin || !customerEmail) {
      return go(`${base(token)}?error=pay`);
    }
    const returnBase = `${origin}${base(token)}`;
    // The words on the hosted Stripe line come from the diver's own bundle here,
    // not from `src/db` (docs ADR 20260731-domain-layer-copy-leaks). Only
    // `startBookingCheckout` knows whether the trip's deposit policy makes this
    // a deposit or the whole fare, so it asks — the caller supplies the words for
    // both branches.
    const t = diverTranslator(recipientLocale(ctx.ownLocale, ctx.data.shop.defaultLocale));
    const page = {
      shopId: ctx.data.shop.id,
      customerEmail,
      successUrl: `${returnBase}?pay=paid`,
      cancelUrl: `${returnBase}?pay=cancelled`,
    };
    const outcome = await recovered("trip_checkout", null, () =>
      paysBalance
        ? startBalanceCheckout(ctx.db, {
            ...page,
            bookingId: ctx.bookingId,
            describeLine: (parts) => t("checkoutLine.balance", parts),
          })
        : startBookingCheckout(ctx.db, {
            ...page,
            tripId: ctx.data.trip.id,
            bookingIds: [ctx.bookingId],
            describeLine: (parts) => describeCheckoutLine(t, parts),
          }),
    );
    if (outcome && !outcome.ok && outcome.reason === "hold_checkout_window")
      return go(`${base(token)}?error=hold-pay`);
    const url = outcome?.ok ? outcome.checkout.checkoutUrl : null;
    if (!url) return go(`${base(token)}?error=pay`);
    return go(url);
  },
});

/**
 * **Ask to move** (H-20261014-ask-to-move). Past the free-cancellation window, cancelling
 * forfeits what was paid; this files a request in the shop's Inbox naming the
 * seat instead, with the diver's optional note. Nothing moves here: moving a
 * paid seat stays staff-side (ADR 20260821-the-diver-may-release-their-own-seat).
 *
 * Re-derived from the page's own read, never the form: only an `open` ask is
 * filed, so a held seat, a seat inside the window or one already asked about
 * is refused for who is asking. A repeat is the same row (`recordMoveAsk`),
 * and only a row this tap filed says "Sent": an ask that already stood is
 * shown as the page's own asked line, never reported as news.
 */
const moveAskForm = z.object({ note: formValue(), tripId: single(z.uuid()) });

export const askToMoveAction = defineTokenAction({
  door: throttled("booking-move-ask", RATE_LIMITS.bookingSelfCancel, readyWriteDoor),
  run: async (ctx, _input, { form: formData }) => {
    const { token } = ctx;
    const moveAsk = ctx.data.kind === "live" ? ctx.data.moveAsk : null;
    if (moveAsk && moveAsk !== "open") return go(`${base(token)}#move-ask`);
    if (moveAsk !== "open") return go(`${base(token)}?error=move-ask`);
    const parsed = parseForm(moveAskForm, formData);
    if (!parsed.ok || parsed.data.tripId !== ctx.data.trip.id) {
      return go(`${base(token)}?error=move-ask`);
    }
    const { note } = parsed.data;
    const outcome = await recordMoveAsk(ctx.db, {
      shopId: ctx.data.shop.id,
      bookingId: ctx.bookingId,
      expectedTripId: ctx.data.trip.id,
      note: typeof note === "string" ? note : null,
      now: nowDate(),
    }).catch((error: unknown) => {
      if (isLockWaitRefusal(error)) return { status: "not_found" as const };
      throw error;
    });
    if (outcome.status === "not_found") return go(`${base(token)}?error=move-ask`);
    if (outcome.status === "already")
      return go(`${base(token)}#move-ask`, { revalidate: [base(token)] });
    // Within a day of the boat, owners and managers are emailed too;
    // farther out the Inbox row is enough. Never throws.
    await alertStaffToMoveAsk(ctx.db, {
      shopId: ctx.data.shop.id,
      messageId: outcome.id,
      now: nowDate(),
    });
    return go(`${base(token)}?saved=move-ask#move-ask`, { revalidate: [base(token)] });
  },
});

/**
 * **"Ask to move to Thu 12:00" from a called-off departure's card**
 * (H-20261022-called-off-boat-offers). The same Inbox ask as `askToMoveAction`, filed
 * against the stranded seat with the offered boat written into its note; the
 * desk confirms it with its ordinary move, so nothing moves or is charged
 * here.
 *
 * The link opens nothing else (`strandedContextFor`). The offer is computed
 * again for the link's own booking and shop, and the posted trip id is only
 * compared against it: a forged or stale id, or a boat that filled since the
 * page drew it, files nothing and the card redraws with what is true now.
 */
const moveOfferForm = z.object({ tripId: text() });

export const askToMoveFromCancelledAction = defineTokenAction({
  door: strandedMoveAskDoor,
  run: async (ctx, _input, { form }) => {
    const { token } = ctx;
    const now = nowDate();
    const ask = await strandedMoveAsk(ctx.db, {
      shopId: ctx.shopId,
      bookingId: ctx.bookingId,
      now,
    });
    if (ask?.state === "asked") return go(`${base(token)}#move-ask`);
    const { tripId } = readForm(moveOfferForm, form);
    if (ask?.state !== "open" || ask.offer.tripId !== tripId) {
      return go(`${base(token)}?error=move-ask#move-ask`);
    }
    const shop = await getShopById(ctx.db, ctx.shopId);
    if (!shop) return go(`${base(token)}?error=move-ask#move-ask`);
    // In the shop's own language: the desk reads it, and it names the boat the
    // card offered so nobody has to work out which one.
    const locale = recipientLocale(null, shop.defaultLocale);
    const note = diverTranslator(locale)("ready.moveOffer.note", {
      title: ask.offer.title,
      when: formatPlannedDateTimeTz(ask.offer.startsAt, locale, shop.timezone),
    });
    const outcome = await recordMoveAsk(ctx.db, {
      shopId: ctx.shopId,
      bookingId: ctx.bookingId,
      calledOff: true,
      note,
      now,
    }).catch((error: unknown) => {
      // A bounded lock wait is the same quiet notice as `askToMoveAction`'s.
      if (isLockWaitRefusal(error)) return { status: "not_found" as const };
      throw error;
    });
    if (outcome.status === "not_found") return go(`${base(token)}?error=move-ask#move-ask`);
    if (outcome.status === "already") {
      return go(`${base(token)}#move-ask`, { revalidate: [base(token)] });
    }
    await alertStaffToMoveAsk(ctx.db, { shopId: ctx.shopId, messageId: outcome.id, now });
    return go(`${base(token)}?saved=move-ask#move-ask`, { revalidate: [base(token)] });
  },
});

/**
 * **A party lead pays for one seat they added**. The seat's id
 * arrives in the form, so it is the db function that decides whether it is
 * this lead's, unclaimed, unpaid and on this departure; here only the page's
 * own gate (`canPayPartySeats`) and a per-IP bucket come first. Every refusal
 * is the same quiet notice: the seat stays held, and a failure never reads as
 * a lost seat.
 */
const partySeatPayForm = z.object({ seatBookingId: formValue() });

export const payForPartySeatFromReady = defineTokenAction({
  door: throttled("booking", RATE_LIMITS.booking, readyWriteDoor),
  run: async (ctx, _input, { form: formData }) => {
    const { token } = ctx;
    const origin = publicAppUrl();
    const { seatBookingId } = readForm(partySeatPayForm, formData);
    const customerEmail =
      ctx.data.kind === "live" && ctx.data.canPayPartySeats ? ctx.data.diver.email : null;
    if (!origin || !customerEmail || typeof seatBookingId !== "string") {
      return go(`${base(token)}?error=seat-pay`);
    }
    const returnBase = `${origin}${base(token)}`;
    const t = diverTranslator(recipientLocale(ctx.ownLocale, ctx.data.shop.defaultLocale));
    const outcome = await recovered("party_seat_checkout", null, () =>
      startPartySeatCheckout(ctx.db, {
        shopId: ctx.data.shop.id,
        tripId: ctx.data.trip.id,
        leadBookingId: ctx.bookingId,
        seatBookingId,
        customerEmail,
        successUrl: `${returnBase}?pay=seat-paid#party-seats`,
        cancelUrl: `${returnBase}?pay=cancelled#party-seats`,
        describeLine: (parts) => describeCheckoutLine(t, parts),
        describeBalance: (parts) => t("checkoutLine.balance", parts),
      }),
    );
    if (outcome && !outcome.ok && outcome.reason === "hold_checkout_window")
      return go(`${base(token)}?error=hold-pay#party-seats`);
    const url = outcome?.ok ? outcome.checkout.checkoutUrl : null;
    if (!url) return go(`${base(token)}?error=seat-pay#party-seats`);
    return go(url);
  },
});

/**
 * Cancel the diver's own booking. Rate-limited harder than the rest of this
 * file — this is irreversible and, when paid, moves money. Cancellation and
 * refund stay the two independent steps the staff path uses (docs H-20260724-payment-deposit-cancellation-refund): the
 * seat is freed by `selfCancelBooking` first, and a refund failure afterward
 * never re-opens it or blocks the cancellation the diver already sees.
 *
 * A party lead's unclaimed seats go with them (batch 6 item 10), released in
 * the same transaction and then refunded one by one under the same policy as
 * the lead's own. A claimed seat stays, and the cancelled page says which.
 *
 * The move a diver cannot make here is a *move* — rescheduling is the shop's
 * (ADR 20260821-the-diver-may-release-their-own-seat).
 */
export const cancelMyBookingAction = defineTokenAction({
  door: throttled("booking-self-cancel", RATE_LIMITS.bookingSelfCancel, readyDoor),
  run: async (ctx, _input, _request) => {
    const { token } = ctx;

    const shopId = ctx.data.shop.id;
    const cancelled = await selfCancelBooking(ctx.db, {
      shopId,
      bookingId: ctx.bookingId,
      withUnclaimedParty: true,
    });
    if (!cancelled.ok) return go(`${base(token)}?error=cancel`);
    await trackEvent({ name: "booking_cancelled", source: "diver" });

    // The refund outcome itself is never trusted back from the client for the
    // notice: `?cancelled=1` here is only a trigger telling the page to look,
    // not the source of truth. The page re-derives what actually happened from
    // the booking's own current payment status — an edited or replayed query
    // string cannot be used to claim a refund that did not happen, or hide one
    // that did.
    await settleSelfCancelledSeat(ctx.db, {
      shopId,
      bookingId: ctx.bookingId,
      notify: true,
      partyOutcome: cancelled.party,
    });
    await settleReleasedPartySeats(ctx.db, {
      shopId,
      leadBookingId: ctx.bookingId,
      party: cancelled.party,
    });
    return go(`${base(token)}?cancelled=1`);
  },
});

/**
 * **The one transactional thing a dead trip-prep link still offers: send its
 * owner a fresh one.**
 *
 * Nothing here hands the caller new access. The replacement goes to the address
 * already on the booking, and only an outcome code comes back to the page — so
 * a leaked stale URL can trigger a delivery to its owner and nothing more. The
 * rules live with `planReadinessLinkRescue`; this is the two rate-limit nets
 * around it, and it is the waiver page's action with the nouns changed.
 */
const RESCUE_PARAM: Record<ReadinessLinkRescue, string> = {
  sent: "ok",
  no_email: "none",
  current_link_live: "live",
  unavailable: "unavailable",
  failed: "failed",
};

export const emailFreshReadinessLinkAction = defineTokenAction({
  // Two nets, because they bound different abuses: the shared per-IP bucket — the same one every
  // other action on this page spends from — stops one client hammering many tokens, and the narrow
  // bucket below stops many clients hammering one diver's inbox.
  door: throttledLinkDoor(
    "readiness-token",
    RATE_LIMITS.capabilityAction,
    (token) => `${base(token)}?sent=rate`,
  ),
  run: async (token) => {
    const db = await getDb();
    // **Decide first, spend second.** Every refusal is reached from reads alone,
    // and none of them costs the diver anything. Spending the per-inbox budget
    // before deciding meant a leaked dead URL could burn it on answers that sent
    // nothing — five taps at a booking holding a live link returned
    // `current_link_live` five times and left the real diver rate-limited for the
    // hour.
    const plan = await planReadinessLinkRescue(db, token);
    if (!plan.ok) return go(`${base(token)}?sent=${RESCUE_PARAM[plan.reason]}`);

    // The narrow bucket belongs to the **inbox**, so it is keyed by the booking
    // the stale link resolves to — not by the URL. A booking accumulates a dead
    // capability every time one is issued, and keying by token would hand each of
    // those leaked URLs its own full budget: one holder with a handful of old
    // links could spray the same mailbox N times over. Keyed by booking, every
    // link ever issued for it spends from one budget. `rateLimitKey` hashes it,
    // so a booking id is never held as a literal key.
    const inboxKey = rateLimitKey("readiness-link-resend", "booking", plan.bookingId);
    if (!(await checkRateLimit(inboxKey, RATE_LIMITS.readinessLinkResendByBooking)).allowed) {
      return go(`${base(token)}?sent=rate`);
    }

    return go(`${base(token)}?sent=${RESCUE_PARAM[await sendPlannedReadinessLink(db, plan)]}`);
  },
});

/**
 * **"Add a seat"**: bring a friend on the
 * booking this page belongs to. Authorized by the verified readiness token
 * like every action here; `addPartySeat` re-checks the trip's capacity and
 * admission inside its own transaction, so this route only maps its answer to
 * a notice. The new seat's claim link appears in the party panel on the page
 * the redirect lands on.
 */
const addSeatForm = z.object({ seatName: single(diverNameSchema) });

export const addSeatFromReady = defineTokenAction({
  // A seat is a booking, so it spends the same per-IP budget the schedule's
  // booking form does, on top of the token chokepoint every action here takes.
  door: throttled("booking", RATE_LIMITS.booking, readyWriteDoor),
  run: async (ctx, _input, { form: formData }) => {
    const { token } = ctx;
    if (ctx.data.kind !== "live" || !ctx.data.canAddSeat) return go(`${base(token)}?error=seat`);
    const parsed = parseForm(addSeatForm, formData);
    if (!parsed.ok) return go(`${base(token)}?error=seat-name`);
    // **Per booking, decided first** (security review of layer 8, D3): the link
    // is shared by design, so the per-IP bucket above is not the cap on how many
    // seats one booking can add. Every holder of this link spends from one
    // bucket, and only once the page has said a seat may be added.
    if (
      !(
        await checkRateLimit(
          rateLimitKey("ready-add-seat", "booking", ctx.bookingId),
          RATE_LIMITS.readyAddSeatByBooking,
        )
      ).allowed
    ) {
      return go(bounceTarget(token, "rate_limited"));
    }
    const outcome = await addPartySeat(ctx.db, {
      shopId: ctx.data.shop.id,
      leadBookingId: ctx.bookingId,
      seatName: parsed.data.seatName,
    }).catch((error: unknown) => {
      log("ready.add_seat_failed", "error", {
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      return null;
    });
    if (!outcome) return go(`${base(token)}?error=seat`);
    if (!outcome.ok) {
      const code =
        outcome.reason === "trip_full" || outcome.reason === "divers_full"
          ? "seat-full"
          : outcome.reason === "trip_prerequisite" ||
              outcome.reason === "course_prerequisite" ||
              outcome.reason === "course_ratio_full"
            ? "seat-ask-shop"
            : outcome.reason === "party_full"
              ? "seat-party-full"
              : "seat";
      return go(`${base(token)}?error=${code}`);
    }
    await trackEvent({ name: "booking_completed", source: "diver", partySize: 1 });
    return go(`${base(token)}?saved=seat#party-seats`, { revalidate: [base(token)] });
  },
});
