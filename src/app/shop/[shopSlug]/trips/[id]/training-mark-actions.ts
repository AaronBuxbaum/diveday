"use server";

import { z } from "zod";
import {
  clearTrainingDive,
  type MarkTrainingDiveOutcome,
  markTrainingDive,
} from "@/db/training/training-marks";
import { text } from "@/features/platform/form-parse";
import { defineAction, land } from "@/features/platform/server-action";
import { uuidParam } from "@/lib/platform/uuid";
import { requireRosterBooking } from "./roster-booking";
import { tripBound, tripConfigGate, tripPage } from "./trip-config";

/**
 * A training dive on a charter seat, marked and cleared from
 * the departure's Trip page. Both take `tripConfigGate` (owner, manager,
 * instructor); clearing one with forms owed is narrowed again by the writer.
 * Their gate is pinned beside them (`training-mark-actions.authz.test.ts`).
 */

const trainingMarkForm = z.object({
  bookingId: text(),
  enrollmentBookingId: text(),
});

/** Each refused training mark, as the roster's notice code. */
const TRAINING_MARK_NOTICE = {
  not_authorized: "not-authorized",
  not_found: "training-mark-invalid",
  departure_over: "training-mark-over",
  enrollment_ended: "training-mark-over",
  seat_held: "training-mark-invalid",
  already_marked: "training-mark-already",
  seat_on_course_session: "training-mark-invalid",
  seat_not_diving: "training-mark-invalid",
  enrollment_missing: "training-mark-invalid",
  enrollment_other_person: "training-mark-invalid",
  enrollment_canceled: "training-mark-invalid",
  enrollment_held: "training-mark-invalid",
  enrollment_not_diving: "training-mark-invalid",
  not_a_course_session: "training-mark-invalid",
  ends_before_departure: "training-mark-invalid",
} as const satisfies Record<Extract<MarkTrainingDiveOutcome, { ok: false }>["reason"], string>;

/**
 * **Mark a seat on this departure as a training dive** for one of the diver's
 * course seats, so boarding asks that course's forms on it.
 * Trip definition's gate (`tripConfigGate`: owner, manager or instructor),
 * as the ADR names; `markTrainingDive` re-reads the roles and every condition
 * of the mark before it writes, and refuses a second course on a marked seat.
 */
export const markTrainingDiveAction = defineAction({
  gate: tripConfigGate,
  bound: tripBound,
  input: trainingMarkForm,
  run: async (ctx, fields, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    const bookingId = uuidParam(fields.bookingId);
    const enrollmentBookingId = uuidParam(fields.enrollmentBookingId);
    if (!bookingId || !enrollmentBookingId) return land(back, "training-mark-invalid");
    const db = ctx.db;
    await requireRosterBooking(db, s.user.shopId, tripId, bookingId, back);
    const outcome = await markTrainingDive(db, {
      shopId: s.user.shopId,
      bookingId,
      enrollmentBookingId,
      actorPersonId: s.user.personId,
    });
    ctx.revalidate(ctx.path("trips", tripId, "manifest"));
    return land(back, outcome.ok ? "training-marked" : TRAINING_MARK_NOTICE[outcome.reason], {
      extra: {
        bid: bookingId,
      },
    });
  },
});

/**
 * **Clear a seat's training mark.** The same gate as marking; clearing one
 * whose forms are still owed (or that no longer stands) relaxes a boarding
 * block, and `clearTrainingDive` then takes only someone who manages the
 * shop's forms or the enrollment's own instructor, and stamps who did it.
 */
export const clearTrainingDiveAction = defineAction({
  gate: tripConfigGate,
  bound: tripBound,
  input: trainingMarkForm,
  run: async (ctx, fields, tripId) => {
    const back = tripPage(ctx, tripId);
    const s = ctx.session;
    const bookingId = uuidParam(fields.bookingId);
    if (!bookingId) return land(back, "training-mark-invalid");
    const db = ctx.db;
    await requireRosterBooking(db, s.user.shopId, tripId, bookingId, back);
    const outcome = await clearTrainingDive(db, {
      shopId: s.user.shopId,
      bookingId,
      actorPersonId: s.user.personId,
    });
    ctx.revalidate(ctx.path("trips", tripId, "manifest"));
    return land(
      back,
      outcome.ok
        ? "training-cleared"
        : outcome.reason === "forms_owed"
          ? "training-mark-forms-owed"
          : outcome.reason === "not_authorized"
            ? "not-authorized"
            : outcome.reason === "departure_over"
              ? "training-mark-over"
              : "training-mark-invalid",
      { extra: { bid: bookingId } },
    );
  },
});
