"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import { offerDepartureToDiver } from "@/db/bookings/interest-offers";
import { checkInBooking, undoCheckInBooking } from "@/features/boarding/check-in";
import {
  markBookingNoShow,
  settleDockObservations,
  undoBookingNoShow,
} from "@/features/boarding/no-show";
import { turnBookingAway } from "@/features/boarding/turn-away";
import { parseForm } from "@/features/platform/form-parse";
import {
  arrive,
  defineAction,
  defineAnswer,
  land,
  reasonNotice,
} from "@/features/platform/server-action";
import { TURN_AWAY_REASONS } from "@/lib/boarding/turn-away";
import { noticeUrl } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import { requireRosterBooking } from "../roster-booking";
import { tripBound } from "../trip-config";
import { counterQueuePath } from "./focus";

/** Every door here posts one field: the seat it acts on. */
const bookingForm = z.object({
  bookingId: z.string().refine((id) => uuidParam(id) !== undefined),
});

/** The posted seat, or the counter's `invalid` notice back on this departure. */
function bookingIdFrom(formData: FormData, back: string): string {
  const parsed = parseForm(bookingForm, formData);
  if (!parsed.ok) redirect(noticeUrl(back, "invalid"));
  return parsed.data.bookingId;
}

/**
 * **Every refusal lands back on the boat the staffer was working.**
 *
 * The counter is one departure's Trip page once arrivals open (ADR 20261001-logbook), bound to that
 * departure by the page. `counterQueuePath` (./focus.ts) is the one
 * place the path back is built — including its `shopPath` escaping, since
 * `tripId` reaches an action as an ordinary caller-supplied argument.
 *
 * **And the `bookingId` every one of them reads is shape-checked before it is
 * spent, not merely checked for empty** (`uuidParam`, src/lib/platform/uuid.ts). These
 * ids land in `eq(bookings.id, …)` a few frames later, and Postgres does not
 * coerce a malformed literal there — it raises `invalid input syntax for type
 * uuid`. So a truncated id took the counter down with an error page at exactly
 * the moment the queue's own `invalid` notice was the honest answer. The same
 * guard the trip roster's actions already carry, pinned the same way on both
 * surfaces (`actions.ids.test.ts`).
 */
export const checkInAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId): Promise<{ ok: true }> => {
    const session = ctx.session;
    const back = counterQueuePath(ctx.shopSlug, tripId);
    const bookingId = bookingIdFrom(ctx.form, back);
    const db = ctx.db;
    // A seat from another departure is not this counter's (../roster-booking.ts).
    await requireRosterBooking(
      db,
      session.user.shopId,
      tripId,
      bookingId,
      noticeUrl(back, "invalid"),
    );

    const outcome = await checkInBooking(db, {
      shopId: session.user.shopId,
      bookingId,
      recordedByPersonId: session.user.personId,
      // The departure the desk is looking at: a seat moved since the roster
      // check above is not checked in on its new boat.
      expectedTripId: tripId,
    });
    if (outcome.ok) {
      // No success banner: the diver's row sinking into the settled group,
      // wearing its drawn check where the finger just was, is the confirmation
      // (docs/design/forms-and-controls.md; design principle 9). A duplicate tap
      // lands on the same settled row, which already says everything a banner
      // would. Refusals below keep their notices — they have no row state to
      // land on.
      //
      // Nothing is carried back about *which* row settled, because nothing on
      // the page needs it any more: the row used to wear a "tap again to undo"
      // sentence, and a settled control that a finger just put into that state
      // is its own affordance.
      //
      // Redirecting to the same path forces the server-rendered row to settle;
      // unlike a bare revalidation it also refreshes the current browser view.
      ctx.revalidate(back);
      return { ok: true };
    }
    // `not_ready` carries the diver's booking/trip so the notice can link
    // straight to their guest row instead of just naming the problem.
    if (outcome.reason === "not_ready" && outcome.tripId) {
      arrive(land(back, "not-ready", { extra: { bid: bookingId, tid: outcome.tripId } }));
    }
    // `outcome.reason` is a domain code in the domain's own casing; `noticeUrl`
    // encodes it and normalises it to the one spelling the queue's notice map
    // holds. Interpolating it raw was how a value carrying `&` or `#` could
    // append query params of its own.
    arrive(land(back, reasonNotice(outcome.reason)));
  },
});

/**
 * The re-tap half of the queue's one-tap row: a settled "Checked in" row
 * tapped again reopens the arrival queue (design principle 7 — a
 * high-frequency toggle gets re-tap undo, never a blocking confirm). The
 * correction lands in the activity trail as its own event.
 */
export const undoCheckInAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId): Promise<{ ok: true }> => {
    const session = ctx.session;
    const back = counterQueuePath(ctx.shopSlug, tripId);
    const bookingId = bookingIdFrom(ctx.form, back);
    const db = ctx.db;
    // A seat from another departure is not this counter's (../roster-booking.ts).
    await requireRosterBooking(
      db,
      session.user.shopId,
      tripId,
      bookingId,
      noticeUrl(back, "invalid"),
    );

    const outcome = await undoCheckInBooking(db, {
      shopId: session.user.shopId,
      bookingId,
      recordedByPersonId: session.user.personId,
      // The departure the desk is looking at: a seat moved since the roster
      // check above is not checked in on its new boat.
      expectedTripId: tripId,
    });
    if (outcome.ok) {
      // Same rule as checking in: the row reverting to its tappable "Check in ○"
      // state is the confirmation — no banner restating it from the top of the
      // page, and no navigation to deliver one.
      ctx.revalidate(back);
      return { ok: true };
    }
    arrive(
      land(
        back,
        outcome.reason === "not_checked_in" ? "not-bookable" : reasonNotice(outcome.reason),
      ),
    );
  },
});

/**
 * **"Not here" — the counter records that a diver never turned up**, and the seat goes back to the
 * shop as the consequence of that one
 * tap.
 *
 * The two halves below are shaped exactly like `checkInAction` and
 * `undoCheckInAction` above, for the reason those two are shaped that way: a
 * refusal has to land back on the boat the staffer was working, or a queue
 * holding three departures answers a question about the wrong one.
 *
 * This layer adds nothing to the gate. `noShowGate` decides on the page
 * whether the disclosure is drawn, and `markBookingNoShow` runs it again
 * against locked rows because that is the run that counts; a third opinion in
 * between is one nobody asked for.
 */
export const markNoShowAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const session = ctx.session;
    const back = counterQueuePath(ctx.shopSlug, tripId);
    const bookingId = bookingIdFrom(ctx.form, back);
    const db = ctx.db;
    // A seat from another departure is not this counter's (../roster-booking.ts).
    await requireRosterBooking(
      db,
      session.user.shopId,
      tripId,
      bookingId,
      noticeUrl(back, "invalid"),
    );

    const outcome = await markBookingNoShow(db, {
      shopId: session.user.shopId,
      bookingId,
      recordedByPersonId: session.user.personId,
    });
    if (outcome.ok) {
      // No success banner, the same rule the two taps above follow: the row
      // moves into the "Not here" group wearing that word and its Undo, and the
      // panel under it says who the seat can go to. A sentence at the top of the
      // page would restate that a screen away (design principle 9).
      ctx.revalidate(back);
      return;
    }
    arrive(land(back, reasonNotice(`no_show_${outcome.reason}`)));
  },
});

/** The undo posts the seat and its tap's own key, so a retried send is one observation. */
const undoNoShowForm = z.object({
  bookingId: z.string().refine((id) => uuidParam(id) !== undefined),
  // The desk draws one per tap; a form without one still records, as a tap nobody retries.
  observationKey: z
    .string()
    .refine((key) => uuidParam(key) !== undefined)
    .optional(),
});

/**
 * **"They're here"**: the diver who walks up as the lines come off.
 *
 * The tap is recorded before anything else is asked (`undoBookingNoShow`), so
 * a sold seat or a busy departure never loses it. The row settles into its
 * seat when the boat has room; otherwise the departure keeps the observation
 * open and says why, and a pending one is settled again after the response.
 */
export const undoNoShowAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const session = ctx.session;
    const back = counterQueuePath(ctx.shopSlug, tripId);
    const parsed = parseForm(undoNoShowForm, ctx.form);
    if (!parsed.ok) arrive(land(back, "invalid"));
    const { bookingId, observationKey } = parsed.data;
    const db = ctx.db;
    // A seat from another departure is not this counter's (../roster-booking.ts).
    await requireRosterBooking(
      db,
      session.user.shopId,
      tripId,
      bookingId,
      noticeUrl(back, "invalid"),
    );

    const outcome = await undoBookingNoShow(db, {
      shopId: session.user.shopId,
      tripId,
      bookingId,
      recordedByPersonId: session.user.personId,
      clientKey: observationKey,
    });
    if (!outcome.ok) {
      arrive(land(back, reasonNotice(`no_show_${outcome.reason}`)));
    }
    if (outcome.state === "conflict") {
      arrive(land(back, reasonNotice(`no_show_${outcome.conflict}`)));
    }
    if (outcome.state === "applied") {
      ctx.revalidate(back);
      return;
    }
    if (outcome.state === "dismissed") {
      arrive(land(back, "no-show-dismissed"));
    }
    const shopId = session.user.shopId;
    after(() => settleDockObservations(db, { shopId, tripId: outcome.tripId, by: "automatic" }));
    arrive(land(back, "no-show-pending"));
  },
});

const turnAwayForm = z.object({
  bookingId: z.string().refine((id) => uuidParam(id) !== undefined),
  reason: z.enum(TURN_AWAY_REASONS),
});

/**
 * **"Turned away" — the desk saw this diver and would not board them**
 * (H-20261015-who-may-turn-someone: any active staff, blocked rows only).
 *
 * Shaped like `markNoShowAction`: the seat must be this departure's, and every
 * refusal lands back on this boat. The reason is shape-checked against the
 * enum here, and `turnBookingAway` checks it against the row's live blockers
 * under the seat's lock, which is the check that counts — a posted reason the
 * row does not show is refused, never stored.
 */
export const turnAwayAction = defineAnswer({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const session = ctx.session;
    const back = counterQueuePath(ctx.shopSlug, tripId);
    const parsed = parseForm(turnAwayForm, ctx.form);
    if (!parsed.ok) arrive(land(back, "invalid"));
    const { bookingId, reason } = parsed.data;
    const db = ctx.db;
    // A seat from another departure is not this counter's (../roster-booking.ts).
    await requireRosterBooking(
      db,
      session.user.shopId,
      tripId,
      bookingId,
      noticeUrl(back, "invalid"),
    );

    const outcome = await turnBookingAway(db, {
      shopId: session.user.shopId,
      bookingId,
      reason,
      recordedByPersonId: session.user.personId,
    });
    if (outcome.ok) {
      // No banner: the row moves into the released group wearing "Turned away"
      // and its reason, with the move and refund doors under it.
      ctx.revalidate(back);
      return;
    }
    arrive(land(back, reasonNotice(`turn_away_${outcome.reason}`)));
  },
});

const offerForm = z.object({
  offerTripId: z.string().refine((id) => uuidParam(id) !== undefined),
  personId: z.string().refine((id) => uuidParam(id) !== undefined),
});

/**
 * **"Email them this date"**: the no-show
 * panel's rebooking door, sent to the diver in one tap. A direct invitation to
 * the sister departure (`offerDepartureToDiver`), so the diver books the seat
 * from the link themselves; the counter seats nobody and charges nothing.
 * Lands back on this boat with a notice that says whether mail went, and when
 * it did not, why, so the staffer knows to call.
 */
export const offerAnotherDayAction = defineAction({
  gate: "staff",
  bound: tripBound,
  run: async (ctx, _input, tripId) => {
    const session = ctx.session;
    const back = counterQueuePath(ctx.shopSlug, tripId);
    const parsed = parseForm(offerForm, ctx.form);
    if (!parsed.ok) return land(back, "invalid");
    // The link in the mail is built from the session's own shop, never from the
    // slug the caller posted.
    const outcome = await offerDepartureToDiver(ctx.db, {
      shopId: session.user.shopId,
      shopSlug: session.user.shopSlug,
      tripId: parsed.data.offerTripId,
      personId: parsed.data.personId,
      createdByPersonId: session.user.personId,
    });
    return land(
      back,
      outcome === "sent"
        ? "offer-sent"
        : outcome === "already_sent"
          ? "offer-already-sent"
          : outcome === "opted_out"
            ? "offer-opted-out"
            : outcome === "unavailable"
              ? "offer-unavailable"
              : "offer-not-sent",
    );
  },
});
