"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { canPersonOverrideCertBlock, canPersonRefund } from "@/db/accounts/authz";
import {
  type RestoreBookingOutcome,
  restoreBooking,
  setBookingDietaryNote,
  setBookingParticipantType,
  setBookingPickupDetails,
} from "@/db/bookings/bookings";
import { deliverSeatOffer, type SeatOfferDelivery } from "@/db/bookings/interest-offers";
import {
  askForDeparture,
  askForDepartureAsKnownDiver,
  type DepartureAskOutcome,
  ensureDepartureInterest,
} from "@/db/bookings/interests";
import { getDb } from "@/db/client";
import { recordShopActivity } from "@/db/day/shop-activity";
import { getBookingPayment } from "@/db/money/payments";
import { seatClashesAfterMove } from "@/db/people/person-clashes";
import { shopHasFeatureOn } from "@/db/shop-setup/shops";
import { requireShopSurface } from "@/features/accounts/session";
import { sendBookingCancelledNotice } from "@/features/bookings/booking-cancelled-notice";
import { carryInterests } from "@/features/bookings/interest-roll";
import { type MoveSeatRefusal, moveParty, moveSeat } from "@/features/bookings/seat-diver";
import { createInvitationUnderCooldown } from "@/features/crew-and-boats/invite-suggestions";
import {
  markCancellationRefundOwed,
  refundCancelledSeat,
} from "@/features/money/owed-cancellation-refunds";
import {
  blankAsAbsent,
  formValue,
  parseForm,
  readForm,
  single,
  text,
} from "@/features/platform/form-parse";
import { revalidateAndRedirect } from "@/features/platform/navigation";
import { PARTICIPANT_TYPES } from "@/lib/bookings/participant-types";
import { signTripAdmissionGate, tripGateBinding } from "@/lib/bookings/trip-admission-gate";
import { isCapturedPaymentStatus } from "@/lib/money/payment-source";
import { diverEmailSchema, diverNameSchema, diverPhoneSchema } from "@/lib/people/person-fields";
import { trackEvent } from "@/lib/platform/analytics";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { nowDate } from "@/lib/time/clock";
import { DIETARY_NOTE_MAX } from "@/lib/trips/lunch-aboard";
import { whoWantsInHref } from "@/lib/trips/trip-clock";
import { refundNotice } from "./refund-notice";
import { removeSeat, requireRosterBooking, tripPath } from "./roster-booking";

/**
 * Wait-listing still parses its own submission here: it is a different
 * mutation (`askForDeparture`) with its own outcomes, and it shares only the
 * form. Seating a diver — hand-entered or picked — goes through the shared
 * `seatNewDiverAction`/`seatExistingDiverAction` (src/app/actions/seat-diver.ts)
 * so every door owes the same consequences.
 */
const addDiverSchema = z.object({
  // Shared diver person-field bounds (src/lib/people/person-fields.ts).
  fullName: single(diverNameSchema),
  email: single(diverEmailSchema),
  phone: blankAsAbsent(diverPhoneSchema),
});

const offerToDiverSchema = z.object({ personId: single(z.uuid()) });

const waitlistRequestForm = z.object({ request: formValue() });

/**
 * **Where a wait-list entry lands** (issue #3741). The departure, or, when the
 * add band was opened from a date request (`?add=1&request=`), the band again,
 * so the request card stays in front of the desk. Wait-listing does not answer
 * the request: it stays open in Requests, and a wait-list entry is never linked
 * to it (a date request is never the wait list). The id is only a place to
 * land, not a lookup; a junk one is dropped.
 */
function waitlistLanding(back: string, formData: FormData): string {
  const value = readForm(waitlistRequestForm, formData).request;
  return typeof value === "string" && uuidParam(value)
    ? `${back}?add=1&request=${encodeURIComponent(value)}`
    : back;
}

/**
 * Where a wait-listed diver is shown: a date request's band when the entry came
 * from one, otherwise Filling's wait list, whatever phase the clock reads.
 */
function waitlistedLanding(back: string): string {
  return back.includes("?") ? back : `${back}?phase=filling#who-wants-in`;
}

const rosterBookingForm = z.object({ bookingId: text() });

/**
 * A wait-list refusal's `?notice=` code. `already_waitlisted` never reaches this
 * table — a repeat joiner is answered as success above, deliberately — but it is
 * spelled out because the union contains it, and a table that quietly omitted an
 * arm would be the ladder this replaced.
 */
const WAITLIST_NOTICE: Record<Extract<DepartureAskOutcome, { ok: false }>["reason"], string> = {
  trip_available: "diver-waitlist-available",
  already_booked: "diver-already",
  already_waitlisted: "diver-waitlisted",
  trip_unavailable: "diver-unavailable",
};

/**
 * An in-person waiver refusal no longer has a `?notice=` code at all: it is
 * answered in the form that produced it, which is also what carries the typed
 * values back (issue #1674). The nine reasons fold onto the three a staffer can
 * act on in `paperWaiverRefused`, and the words are in `paperWaiverCopy`.
 */

/** Staff-entered wait-list entry — only valid once the trip is actually full. */
export async function addToWaitlistAction(shopSlug: string, tripId: string, formData: FormData) {
  const back = waitlistLanding(tripPath(shopSlug, tripId), formData);
  const s = (await requireShopSurface(shopSlug)).session;
  const parsed = parseForm(addDiverSchema, formData);
  // The departure id is narrowed with the diver fields, not after them: a
  // malformed one reaches `eq(trips.id, …)` inside the join and Postgres
  // raises `invalid input syntax for type uuid`, so the staffer gets a 500
  // where the notice below is the honest answer.
  if (!uuidParam(tripId) || !parsed.ok) redirect(noticeUrl(back, "diver-invalid"));
  const outcome = await askForDeparture(await getDb(), {
    shopId: s.user.shopId,
    tripId,
    fullName: parsed.data.fullName,
    email: parsed.data.email,
    phone: parsed.data.phone,
  });
  if (outcome.ok || outcome.reason === "already_waitlisted") {
    await trackEvent({ name: "waitlist_joined", source: "staff" });
    revalidateAndRedirect(back, noticeUrl(waitlistedLanding(back), "diver-waitlisted"));
  }
  redirect(noticeUrl(back, WAITLIST_NOTICE[outcome.reason]));
}

/**
 * **A diver already on file joins the full boat's wait list** (Aaron,
 * 2026-10-23): picked from the search, so the list reuses their record. The
 * same outcomes as a typed entry, plus a record that is not this shop's diver.
 */
export async function addKnownDiverToWaitlistAction(
  shopSlug: string,
  tripId: string,
  formData: FormData,
) {
  const back = waitlistLanding(tripPath(shopSlug, tripId), formData);
  const s = (await requireShopSurface(shopSlug)).session;
  const parsed = parseForm(offerToDiverSchema, formData);
  if (!uuidParam(tripId) || !parsed.ok) redirect(noticeUrl(back, "diver-invalid"));
  const outcome = await askForDepartureAsKnownDiver(await getDb(), {
    shopId: s.user.shopId,
    tripId,
    personId: parsed.data.personId,
  });
  if (outcome.ok || outcome.reason === "already_waitlisted") {
    await trackEvent({ name: "waitlist_joined", source: "staff" });
    revalidateAndRedirect(back, noticeUrl(waitlistedLanding(back), "diver-waitlisted"));
  }
  if (outcome.reason === "not_found") redirect(noticeUrl(back, "diver-invalid"));
  redirect(noticeUrl(back, WAITLIST_NOTICE[outcome.reason]));
}

/**
 * Invites an existing diver without seating them on the departure. A cold
 * invitation is commercial mail (issue #1953), so a diver who turned off
 * courtesy email is not emailed — and the staffer is told so, rather than
 * landing on an "Invited" row that looks like a sent message.
 */
export async function createDirectTripInvitationAction(
  shopSlug: string,
  tripId: string,
  formData: FormData,
) {
  await inviteOneDiver(shopSlug, tripId, formData, { cooldown: false });
}

/**
 * **Invites one past diver the departure suggested** (fifth-loop ideas, items
 * 43 and 44; H-20261014-one-to-one-invite): the same one-to-one invite as above, staff-chosen and for
 * this named departure, and refused for a person already contacted with an
 * invite inside `INVITE_COOLDOWN_DAYS`. The list leaves such people out; this
 * holds the line for a page left open across the window.
 */
export async function invitePastDiverAction(shopSlug: string, tripId: string, formData: FormData) {
  await inviteOneDiver(shopSlug, tripId, formData, { cooldown: true });
}

async function inviteOneDiver(
  shopSlug: string,
  tripId: string,
  formData: FormData,
  rule: { cooldown: boolean },
): Promise<never> {
  const guests = tripPath(shopSlug, tripId);
  const s = (await requireShopSurface(shopSlug)).session;
  const parsed = parseForm(offerToDiverSchema, formData);
  if (!uuidParam(tripId) || !parsed.ok) redirect(`${guests}#invite-person`);
  const db = await getDb();
  const input = {
    shopId: s.user.shopId,
    tripId,
    personId: parsed.data.personId,
    createdByPersonId: s.user.personId,
  };
  let interestId: string | null;
  // A suggestion's invite is past-diver invites' send; any other is a
  // staffer's own reach-out, which no switch refuses (ADR 20261005-optional-shop-features).
  const initiatedBy = rule.cooldown ? ("suggestion" as const) : ("shop" as const);
  if (rule.cooldown) {
    // A suggestion is past-diver invites' (the Features page): off, the list
    // is not drawn and a post from a page left open invites nobody.
    if (!(await shopHasFeatureOn(db, s.user.shopId, "pastDiverInvites"))) {
      redirect(noticeUrl(whoWantsInHref(guests), "invite-unavailable"));
    }
    // A suggestion: the cooldown and the departure's own gate, re-checked
    // under one lock for a page left open (H-20261014-one-to-one-invite; review F1, N2).
    const outcome = await createInvitationUnderCooldown(db, { ...input, now: nowDate() });
    if (outcome.status === "cooldown") {
      redirect(noticeUrl(whoWantsInHref(guests), "invite-cooldown"));
    }
    if (outcome.status === "unavailable") {
      redirect(noticeUrl(whoWantsInHref(guests), "invite-unavailable"));
    }
    interestId = outcome.status === "created" ? outcome.interestId : null;
  } else {
    interestId = (await ensureDepartureInterest(db, input))?.interestId ?? null;
  }
  let delivery: SeatOfferDelivery | null = null;
  if (interestId) {
    delivery = await deliverSeatOffer(db, {
      shopId: s.user.shopId,
      shopSlug,
      tripId,
      interestId,
      initiatedBy,
    });
  }
  revalidatePath(guests);
  redirect(
    delivery === "opted_out"
      ? noticeUrl(whoWantsInHref(guests), "invitation-opted-out")
      : whoWantsInHref(guests),
  );
}

/**
 * Whether a just-cancelled booking held a captured payment, so a staff member
 * who lacks refund permission (H-20260724-staff-role-reach) can be told a refund may be owed rather
 * than a bare "spot is open". Deliberately coarse — it doesn't apply the
 * cancellation window; the owner/manager who picks it up runs the real
 * refund from the Orders list of money owed back.
 */
async function bookingRefundMayBeOwed(
  db: Awaited<ReturnType<typeof getDb>>,
  shopId: string,
  bookingId: string,
): Promise<boolean> {
  const payment = await getBookingPayment(db, shopId, bookingId);
  return isCapturedPaymentStatus(payment?.status);
}

export async function removeBookingAction(shopSlug: string, tripId: string, formData: FormData) {
  const back = tripPath(shopSlug, tripId);
  const s = (await requireShopSurface(shopSlug)).session;
  const { bookingId } = readForm(rosterBookingForm, formData);
  if (!uuidParam(bookingId)) redirect(back);
  const dbi = await getDb();
  await requireRosterBooking(dbi, s.user.shopId, tripId, bookingId, back);
  // Refused, with nothing sent, for a diver marked aboard at sea (H-20261015-aboard-diver-removal-at).
  const from = await removeSeat(dbi, s.user.shopId, bookingId, back, s.user.personId);
  // `removeSeat` answers "cancelled" for a seat already cancelled (a double
  // tap): that removal was counted the first time.
  if (from !== "cancelled") await trackEvent({ name: "booking_cancelled", source: "staff" });
  // Freeing the seat is roster work any staff member does, but moving money is
  // owner/manager work (H-20260724-staff-role-reach, ADR 20260724-role-authorization). A crew member
  // can cancel the booking; the auto-refund below only fires when the actor may
  // refund. When they can't, the seat is still freed and a paid booking hands
  // the refund up to an owner/manager instead of quietly refunding under a role
  // that isn't allowed to.
  if (!(await canPersonRefund(dbi, s.user.shopId, s.user.personId))) {
    const owed = await bookingRefundMayBeOwed(dbi, s.user.shopId, bookingId);
    if (owed) {
      await markCancellationRefundOwed(dbi, {
        shopId: s.user.shopId,
        bookingId,
        reason: "crew_removed",
        by: "shop",
      });
    }
    await sendBookingCancelledNotice(dbi, {
      shopId: s.user.shopId,
      bookingId,
      cancelledBy: "shop",
      from,
      refund: { status: "not_attempted" },
    });
    const notice = owed ? "booking-removed-refund-owner" : "booking-removed";
    revalidateAndRedirect(back, noticeUrl(back, notice, { bid: bookingId }));
  }
  // A cancel inside the shop's stated window auto-refunds a Stripe payment;
  // everything else (no window, counter payment, Stripe off) degrades to the
  // staff-run refund the notice calls out. The seat is already freed above, so
  // a refund failure never blocks the cancellation (docs H-20260724-payment-deposit-cancellation-refund).
  const refund = await refundCancelledSeat(dbi, {
    shopId: s.user.shopId,
    bookingId,
    by: "shop",
  });
  if (
    refund.status !== "no_policy" &&
    refund.status !== "unpaid" &&
    refund.status !== "credit_returned"
  ) {
    await trackEvent({ name: "refund_issued", auto: true, status: refund.status });
  }
  // The refund rode on this staffer's removal; the activity log names them,
  // since the payment trail records only what moved (D5).
  if (refund.status === "refunded") {
    await recordShopActivity(dbi, {
      shopId: s.user.shopId,
      actorPersonId: s.user.personId,
      write: { code: "seat_refunded", bookingId },
    });
  }
  await sendBookingCancelledNotice(dbi, {
    shopId: s.user.shopId,
    bookingId,
    cancelledBy: "shop",
    from,
    refund,
  });
  revalidateAndRedirect(back, noticeUrl(back, refundNotice(refund), { bid: bookingId }));
}

const PARTICIPANT_TYPE_NOTICE = {
  divers_full: "participant-type-divers-full",
  participant_type_unavailable: "participant-type-unavailable",
  on_buddy_team: "participant-type-on-team",
  trip_unavailable: "participant-type-closed",
  boarded_not_ready: "participant-type-boarded",
} as const;

/**
 * "Coming as" on a roster row (ADR 20261007-participant-types): the diver
 * whose ears will not clear and who snorkels instead. Roster work any staffer
 * does, like seating; the rules (divers-only limit, buddy teams, courses, the
 * card check on joining the dive, the boarding re-check, the trail and the
 * catch-up line) are the database's, in one transaction under the trip lock.
 *
 * "Change anyway" past a missing card is the one part that is not open: it is
 * a certification call, owner, manager or instructor (`canOverrideCertBlock`),
 * refused on the live roles before anything is written.
 */
/** The Coming-as form: the seat, what it becomes, and whether "Change anyway" was pressed. */
const participantTypeForm = z.object({
  bookingId: z.string().refine((id) => uuidParam(id) !== undefined),
  participantType: z.enum(PARTICIPANT_TYPES),
  confirmCertBlock: z.literal("1").optional(),
});

export async function setParticipantTypeAction(
  shopSlug: string,
  tripId: string,
  formData: FormData,
) {
  const back = tripPath(shopSlug, tripId);
  const s = (await requireShopSurface(shopSlug)).session;
  const parsed = parseForm(participantTypeForm, formData);
  if (!uuidParam(tripId) || !parsed.ok) redirect(back);
  const { bookingId, participantType: to } = parsed.data;
  const confirmCertBlock = parsed.data.confirmCertBlock === "1";
  const dbi = await getDb();
  await requireRosterBooking(dbi, s.user.shopId, tripId, bookingId, back);
  if (
    confirmCertBlock &&
    !(await canPersonOverrideCertBlock(dbi, s.user.shopId, s.user.personId))
  ) {
    redirect(noticeUrl(back, "not-authorized"));
  }
  const outcome = await setBookingParticipantType(dbi, {
    shopId: s.user.shopId,
    tripId,
    bookingId,
    to,
    actorPersonId: s.user.personId,
    confirmCertBlock,
  });
  if (!outcome.ok) {
    // A seat not on this departure: nothing to say about a seat the staffer
    // cannot act on.
    if (outcome.reason === "not_found") redirect(back);
    if (outcome.reason === "cert_blocked") {
      // Named, and signed to this departure, notice and seat (src/lib/bookings/trip-admission-gate.ts),
      // so the row can ask "Change anyway" knowing which card is missing.
      revalidateAndRedirect(
        back,
        noticeUrl(back, "participant-type-cert", {
          bid: bookingId,
          gate: signTripAdmissionGate(
            outcome.refusal,
            tripGateBinding(tripId, "participant-type-cert", bookingId),
          ),
        }),
      );
    }
    revalidateAndRedirect(
      back,
      noticeUrl(back, PARTICIPANT_TYPE_NOTICE[outcome.reason], { bid: bookingId }),
    );
  }
  // A paid seat that now costs more: saved, and the difference is said out
  // loud rather than left for someone to notice at close-out.
  const saved = outcome.owedCents > 0 ? "participant-type-owed" : "participant-type-set";
  revalidateAndRedirect(back, noticeUrl(back, saved, { bid: bookingId }));
}

/**
 * **"Move to another departure"** on a roster row (ADR
 * 20261013-staff-move-a-seat). Roster work any staff member does, like Remove
 * and "Coming as": nothing is charged or refunded, so no money role is asked
 * for. The seat must be on this departure (`requireRosterBooking`), and
 * `moveSeat` is the one path that moves it and tells the diver.
 */
const moveSeatForm = z.object({
  bookingId: z.string().refine((id) => uuidParam(id) !== undefined),
  toTripId: z.string().refine((id) => uuidParam(id) !== undefined),
  // "1" when the form was drawn for a lead with followers: move the whole party (#2556).
  party: z.literal("1").optional(),
});

const MOVE_SEAT_NOTICE: Record<Exclude<MoveSeatRefusal, "not_found">, string> = {
  not_movable: "seat-move-not-movable",
  departed: "seat-move-departed",
  target_unavailable: "seat-move-unavailable",
  course_mismatch: "seat-move-course",
  already_booked: "seat-move-already",
  earlier_seat: "seat-move-earlier",
  leads_party: "seat-move-party",
  on_buddy_team: "seat-move-buddy",
  roll_call_started: "seat-move-roll-call",
  trip_full: "seat-move-full",
  divers_full: "seat-move-full",
  course_ratio_full: "seat-move-full",
  course_unstaffed: "seat-move-unstaffed",
  course_prerequisite: "seat-move-prerequisite",
  course_min_age: "seat-move-min-age",
  trip_prerequisite: "seat-move-prerequisite",
  date_request_departure_conflict: "seat-move-date-request-conflict",
  date_request_offer_unavailable: "seat-move-date-request-unavailable",
  date_request_party_full: "seat-move-date-request-full",
};

export async function moveSeatAction(shopSlug: string, tripId: string, formData: FormData) {
  const back = tripPath(shopSlug, tripId);
  const s = (await requireShopSurface(shopSlug)).session;
  const parsed = parseForm(moveSeatForm, formData);
  if (!uuidParam(tripId) || !parsed.ok) redirect(back);
  const { bookingId, toTripId } = parsed.data;
  const dbi = await getDb();
  await requireRosterBooking(dbi, s.user.shopId, tripId, bookingId, back);
  if (parsed.data.party) {
    return await moveWholeParty(shopSlug, tripId, toTripId, bookingId, s);
  }
  const moved = await moveSeat(dbi, {
    shopId: s.user.shopId,
    fromTripId: tripId,
    toTripId,
    bookingId,
    actorPersonId: s.user.personId,
  });
  if (!moved.ok) {
    if (moved.reason === "not_found") redirect(back);
    revalidateAndRedirect(
      back,
      noticeUrl(`${back}#move-booking-${bookingId}`, MOVE_SEAT_NOTICE[moved.reason], {
        bid: bookingId,
      }),
    );
  }
  revalidatePath(tripPath(shopSlug, toTripId));
  // Read after the move committed, so a crew edit or another move that landed
  // first is in it (issue #4474). A warning only: the move stands.
  const clashes = await seatClashesAfterMove(dbi, s.user.shopId, toTripId, bookingId);
  const flySafeUnreached = moved.flySafe === "failed" || moved.flySafe.unreached.length > 0;
  const notice = flySafeUnreached
    ? moved.owedCents > 0
      ? "seat-moved-owed-fly-safe-unreached"
      : "seat-moved-fly-safe-unreached"
    : moved.owedCents > 0
      ? "seat-moved-owed"
      : moved.notice === "failed"
        ? "seat-moved-untold"
        : clashes.length > 0
          ? "seat-moved-clash"
          : "seat-moved";
  revalidateAndRedirect(back, noticeUrl(back, notice));
}

/**
 * **Move the whole party** (#2556): the lead's "Move to another departure"
 * moves the lead and every live follower in one transaction (`moveParty`), so a
 * family lands together on the new roster. A refusal anywhere moves nobody and
 * is said in the seat move's own words, on the lead's row; a seat that leads
 * nobody is not this action's business and goes back to the roster.
 */
async function moveWholeParty(
  shopSlug: string,
  tripId: string,
  toTripId: string,
  leadBookingId: string,
  s: Awaited<ReturnType<typeof requireShopSurface>>["session"],
) {
  const back = tripPath(shopSlug, tripId);
  const moved = await moveParty(await getDb(), {
    shopId: s.user.shopId,
    fromTripId: tripId,
    toTripId,
    leadBookingId,
    actorPersonId: s.user.personId,
  });
  if (!moved.ok) {
    if (moved.outcome.reason === "not_found") redirect(back);
    revalidateAndRedirect(
      back,
      noticeUrl(`${back}#move-booking-${leadBookingId}`, MOVE_SEAT_NOTICE[moved.outcome.reason], {
        bid: leadBookingId,
      }),
    );
  }
  revalidatePath(tripPath(shopSlug, toTripId));
  // One sentence for the party; anything a person was not told, or owes, is
  // checked on the roster rather than guessed at here.
  const clean = moved.seats.every(
    (seat) =>
      seat.notice !== "failed" &&
      seat.owedCents === 0 &&
      seat.flySafe !== "failed" &&
      seat.flySafe.unreached.length === 0,
  );
  revalidateAndRedirect(
    back,
    noticeUrl(back, clean ? "party-moved" : "party-moved-check", { count: moved.seats.length }),
  );
}

/**
 * **"Carry the wait list"** from the demand banner (third UX review, item 12):
 * every interest still waiting on this full departure is copied to the one staff
 * chose, and the staffer lands on it, where the wait list's one-tap invite
 * reaches them. Nobody is messaged here.
 */
const carryWaitlistForm = z.object({
  toTripId: z.string().refine((id) => uuidParam(id) !== undefined),
});

export async function carryWaitlistAction(shopSlug: string, tripId: string, formData: FormData) {
  const back = tripPath(shopSlug, tripId);
  const s = (await requireShopSurface(shopSlug)).session;
  const parsed = parseForm(carryWaitlistForm, formData);
  if (!uuidParam(tripId) || !parsed.ok) redirect(back);
  const { toTripId } = parsed.data;
  const carried = await carryInterests(await getDb(), {
    shopId: s.user.shopId,
    fromTripId: tripId,
    toTripId,
  });
  if (!carried.ok) {
    if (carried.reason === "not_found") redirect(back);
    revalidateAndRedirect(back, noticeUrl(back, "waitlist-carry-unavailable"));
  }
  const landing = tripPath(shopSlug, toTripId);
  revalidatePath(back);
  revalidateAndRedirect(
    landing,
    noticeUrl(landing, "waitlist-carried", { count: carried.carried }),
  );
}

/** The roster's word for each way Undo of a removal can land. */
const RESTORE_NOTICES = {
  restored: "booking-restored",
  already_active: "booking-restored",
  trip_full: "booking-restore-full",
  divers_full: "booking-restore-divers-full",
  course_ratio_full: "booking-restore-ratio",
  course_unstaffed: "booking-restore-unstaffed",
  course_prerequisite: "booking-restore-prerequisite",
  course_min_age: "booking-restore-min-age",
  trip_cancelled: "booking-restore-cancelled",
  date_request_departure_conflict: "booking-restore-date-request-conflict",
  date_request_offer_unavailable: "booking-restore-date-request-unavailable",
  date_request_party_full: "booking-restore-date-request-full",
} as const satisfies Record<Exclude<RestoreBookingOutcome, "not_found">, string>;

export async function undoRemoveBookingAction(
  shopSlug: string,
  tripId: string,
  formData: FormData,
) {
  const back = tripPath(shopSlug, tripId);
  const s = (await requireShopSurface(shopSlug)).session;
  const { bookingId } = readForm(rosterBookingForm, formData);
  if (!uuidParam(bookingId)) redirect(back);
  const dbi = await getDb();
  await requireRosterBooking(dbi, s.user.shopId, tripId, bookingId, back);
  // Only a real restore writes its trail line, inside the restore: a refused
  // undo changed nothing, and a line for it would read like the diver went
  // back on the boat.
  const outcome = await restoreBooking(dbi, s.user.shopId, bookingId, {
    actorPersonId: s.user.personId,
  });
  if (outcome === "not_found") redirect(back);
  // Each refusal needs a different thing done about it: the boat's capacity,
  // a course session's own gates (its ratio, its instructor, the student's
  // card or age; issues #3769, #3686), or the trip having been cancelled out
  // from under the roster, where the fix is reinstating the trip.
  const restoreNotice = RESTORE_NOTICES[outcome];
  revalidateAndRedirect(back, noticeUrl(back, restoreNotice));
}

const updatePickupSchema = z.object({
  pickupTime: z.string().trim().max(20).optional(),
  hotelPickupLocation: z.string().trim().max(300).optional(),
});

const dietaryNoteSchema = z.object({
  dietaryNote: z.string().trim().max(DIETARY_NOTE_MAX).optional(),
});

/**
 * **The desk writes a seat's lunch note** (fifth-loop ideas, item 56;
 * dive-domain review F8): for a walk-up, a phone booking, or one person who
 * filled in a whole group's forms. The same note the diver's Day-of form
 * writes, held to the same {@link DIETARY_NOTE_MAX}; a meal preference for the
 * galley, never an allergy record. Any staffer, like the pickup beside it.
 */
export async function updateBookingDietaryNoteAction(
  shopSlug: string,
  tripId: string,
  bookingId: string,
  formData: FormData,
) {
  const s = (await requireShopSurface(shopSlug)).session;
  const back = tripPath(shopSlug, tripId);
  const parsed = dietaryNoteSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) redirect(noticeUrl(back, "dietary-invalid", { bid: bookingId }));
  const db = await getDb();
  await requireRosterBooking(db, s.user.shopId, tripId, bookingId, back);
  // The writer refuses a departure that does not serve lunch aboard (N-a):
  // the roster shows no lunch control there, so nothing was asked of anyone.
  const saved = await setBookingDietaryNote(db, {
    shopId: s.user.shopId,
    bookingId,
    note: parsed.data.dietaryNote ?? null,
  });
  if (!saved) redirect(back);
  revalidatePath(shopPath(shopSlug, "trips", tripId, "prep"));
  revalidatePath(shopPath(shopSlug, "trips", tripId, "manifest"));
  revalidateAndRedirect(back, noticeUrl(back, "dietary-saved", { bid: bookingId }));
}

export async function updateBookingPickupAction(
  shopSlug: string,
  tripId: string,
  bookingId: string,
  formData: FormData,
) {
  const s = (await requireShopSurface(shopSlug)).session;
  const back = tripPath(shopSlug, tripId);
  const parsed = updatePickupSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) {
    redirect(noticeUrl(back, "pickup-invalid", { bid: bookingId }));
  }
  const db = await getDb();
  // Hotel pickups switched off (the Features page): the roster draws no form,
  // so a hand-built post sets nothing. A pickup already set stays.
  if (!(await shopHasFeatureOn(db, s.user.shopId, "hotelPickup"))) redirect(back);
  await requireRosterBooking(db, s.user.shopId, tripId, bookingId, back);
  const pickupTime = parsed.data.pickupTime ? parsed.data.pickupTime.trim() || null : null;
  const hotelPickupLocation = parsed.data.hotelPickupLocation
    ? parsed.data.hotelPickupLocation.trim() || null
    : null;

  await setBookingPickupDetails(db, {
    shopId: s.user.shopId,
    bookingId,
    pickupTime,
    hotelPickupLocation,
  });

  revalidatePath(shopPath(shopSlug));
  revalidatePath(shopPath(shopSlug, "trips", tripId));
  revalidatePath(shopPath(shopSlug, "trips", tripId, "prep"));
  revalidatePath(shopPath(shopSlug, "trips", tripId, "manifest"));
  revalidateAndRedirect(back, noticeUrl(back, "pickup-saved", { bid: bookingId }));
}
