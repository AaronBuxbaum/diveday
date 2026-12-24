import { and, eq, isNull } from "drizzle-orm";
import { publishManifestEvent } from "@/db/boarding/manifest-events";
import {
  type BookingOutcome,
  createBooking,
  createBookingParty,
  type FreshPersonDetails,
  type MoveBookingOutcome,
  moveBooking,
  moveParty as moveWholeParty,
} from "@/db/bookings/bookings";
import type { AppDb } from "@/db/client";
import {
  sendCourseSeatConfirmation,
  sendStaffSeatingConfirmation,
} from "@/db/messages/notifications";
import { recordSeatChange, type SeatChangeCode } from "@/db/platform/operations";
import {
  correctFlySafeForPerson,
  type FlySafeCorrectionOutcome,
} from "@/db/safety/fly-safe-correction";
import { peopleWithRemoved, trips } from "@/db/schema/index";
import { sendSeatMoveNotice } from "@/db/trips/trip-rescheduled";
import type { SendRescheduleNoticesOptions } from "@/db/trips/trip-rescheduled-seat";
import type { IssueAndDeliverWaiverResult } from "@/db/waivers/waiver-delivery";
import {
  issueWaiverOnJoin,
  openJoinSignStep,
  settleJoinWaiverDelivery,
} from "@/db/waivers/waiver-join-send";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import type { TripAdmissionRefusal } from "@/lib/bookings/trip-admission";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";
import { mustExist } from "@/lib/platform/must-exist";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { textStaffSeatingConfirmation } from "./seat-confirmation-text";

/**
 * The one consequence path for a staff seating: the transaction (`createBooking`), the owed waiver, the activity trail and the analytics event. Hand-written copies drifted and left divers unsigned.
 * A door decides who and which trip; real differences are parameters, not a second implementation.
 */

type BookingRefusalReason = Exclude<BookingOutcome, { ok: true }>["reason"];

/** Codes, never sentences (ADR 20260731-domain-layer-copy-leaks). `unavailable` is the `coarse` collapse, distinct from `trip_unavailable` because the boat may be available and the diver is what does not fit. */
export type SeatDiverRefusal = BookingRefusalReason | "unavailable";

/** The crew reading the feed cares which door it came through. */
export type SeatDiverEntry = "roster" | "dock";

/** `specific` keeps every gate distinct for the trip page; `coarse` collapses the course gates into one "not available" for the counter. */
export type SeatDiverRefusalDetail = "specific" | "coarse";

export type SeatDiverPerson =
  /** The name typed into the counter's "same diver?" prompt; `createBooking` decides from it whether the seat is identity-unconfirmed. A search pick passes none and lands released (H-20260916-unconfirmed-identity-withhold-cost). */
  | { personId: string; fromNameMatch?: { typedName: string } }
  | { fullName: string; email?: string; phone?: string; freshPerson?: FreshPersonDetails };

export type SeatDiverInput = {
  shopId: string;
  tripId: string;
  dateRequestInterestId?: string;
  actorPersonId: string;
  diver: SeatDiverPerson;
  entry: SeatDiverEntry;
  refusals: SeatDiverRefusalDetail;
  /** ADR 20261007-participant-types: staff may seat any type; the booking transaction still holds capacity, the divers-only limit and no non-divers on a course. */
  participantType: ParticipantType;
};

/**
 * At the granularity a staffer acts on; the success notice is the only place the difference shows.
 * - `not_needed`: nothing owed (`issueWaiverOnJoin` decides).
 * - `sent`: issued and the email left.
 * - `not_delivered`: a link exists but nothing was mailed (no address, the normal desk case); staff hand it over.
 * - `failed`: no link could be issued.
 * Never fatal: the diver keeps their seat.
 */
export type SeatDiverWaiver = "not_needed" | "sent" | "not_delivered" | "failed";

/**
 * - `sent`: not sailed, and the confirmation (carrying the owed waiver) went out on at least one channel (`reached`).
 * - `not_sent`: owed and could not go.
 * - `not_needed`: sailed, or a held seat owed nothing until confirmed.
 */
type SeatDiverConfirmation = "sent" | "not_sent" | "not_needed";

export type SeatDiverChannel = "email" | "sms" | "whatsapp";

export type SeatDiverResult =
  | {
      ok: true;
      bookingId: string;
      personId: string;
      personName: string;
      waiver: SeatDiverWaiver;
      confirmation: SeatDiverConfirmation;
      /** Email first; non-empty exactly when `confirmation` is `sent`. */
      reached: SeatDiverChannel[];
      dateRequestPartyComplete?: boolean;
      /** The bearer path to hand over when `waiver` is `not_delivered`. */
      waiverPath?: string;
      /** Held (H-20260724-one-person-per-email): the boarding gate refuses it until a staffer confirms identity. Carried out so the staffer does not meet it as a check-in refusal later. */
      identityUnconfirmed: boolean;
    }
  | {
      ok: false;
      reason: SeatDiverRefusal;
      /**
       * Which requirement failed and what the diver holds, so the page can tell "card not on file" from "not that level", where adding a card would wrongly clear a safety gate (H-20260725-two-findings-dive-domain).
       * Absent when a `coarse` surface collapsed it.
       */
      refusal?: TripAdmissionRefusal;
    };

/** Only which sentence; `recordSeatChange` reads the name off the seat. */
function activityCode(entry: SeatDiverEntry): SeatChangeCode {
  switch (entry) {
    // `src/features/boarding/dock-rider.ts`.
    case "dock":
      return "rider_added_at_dock";
    case "roster":
      return "seat_added";
  }
}

function collapse(reason: BookingRefusalReason, detail: SeatDiverRefusalDetail): SeatDiverRefusal {
  if (detail === "specific") return reason;
  return reason === "trip_full" || reason === "divers_full" || reason === "already_booked"
    ? reason
    : reason === "date_request_offer_unavailable" ||
        reason === "date_request_departure_conflict" ||
        reason === "date_request_party_full"
      ? reason
      : "unavailable";
}

/** Only `delivery: "sent"` reached the diver; every other delivery is a link only staff can hand over. `already_completed` is nothing to do, like `null`. */
function waiverOutcome(result: IssueAndDeliverWaiverResult | null): SeatDiverWaiver {
  if (!result) return "not_needed";
  if (!result.ok) return result.reason === "already_completed" ? "not_needed" : "failed";
  return result.delivery === "sent" ? "sent" : "not_delivered";
}

/** The booking is one transaction; the consequences run after it commits, best-effort, and a waiver failure never costs the seat. */
export async function seatDiver(db: AppDb, input: SeatDiverInput): Promise<SeatDiverResult> {
  const outcome = await createBooking(db, {
    actor: "staff",
    shopId: input.shopId,
    tripId: input.tripId,
    dateRequestInterestId: input.dateRequestInterestId,
    participantType: input.participantType,
    ...input.diver,
  });
  if (!outcome.ok) {
    await trackEvent({ name: "booking_blocked", source: "staff", reason: outcome.reason });
    const reason = collapse(outcome.reason, input.refusals);
    // Detail on `unavailable` would contradict the coarse sentence.
    return outcome.reason === "trip_prerequisite" && reason === "trip_prerequisite"
      ? { ok: false, reason, refusal: outcome.refusal }
      : { ok: false, reason };
  }
  await trackEvent({ name: "booking_completed", source: "staff", partySize: 1 });

  return seatConsequences(db, input, outcome);
}

type SeatPartyMemberFacts = {
  /** A parent or guardian co-signs this seat's release. */
  minor: boolean;
  participantType: ParticipantType;
  /** Checked by the caller; written only where the record has none. */
  dateOfBirth?: string;
};

/** A name typed for somebody new, or the record picked from the on-file prompt with its `typedName`. */
export type SeatPartyMember = SeatPartyMemberFacts &
  ({ fullName: string; email?: string; phone?: string } | { personId: string; typedName: string });

export type SeatPartyResult =
  | { ok: true; seats: Extract<SeatDiverResult, { ok: true }>[] }
  | (Extract<SeatDiverResult, { ok: false }> & {
      failedIndex: number;
    });

/**
 * A family in one all-or-nothing transaction (`createBookingParty`), capacity checked for the whole party.
 * "Under 18" writes `minor_declared_at`, so the release asks for a guardian (`guardianSignatureRequired`); it gates nothing at the counter. Each seat is then owed what one walk-in is.
 */
export async function seatParty(
  db: AppDb,
  input: Omit<SeatDiverInput, "diver" | "participantType"> & {
    members: readonly SeatPartyMember[];
  },
): Promise<SeatPartyResult> {
  const outcome = await createBookingParty(
    db,
    input.members.map((member) => ({
      actor: "staff" as const,
      shopId: input.shopId,
      tripId: input.tripId,
      participantType: member.participantType,
      ...("personId" in member
        ? { personId: member.personId, fromNameMatch: { typedName: member.typedName } }
        : { fullName: member.fullName, email: member.email, phone: member.phone }),
      minorDeclared: member.minor || undefined,
    })),
  );
  if (!outcome.ok) {
    await trackEvent({ name: "booking_blocked", source: "staff", reason: outcome.reason });
    const reason = collapse(outcome.reason, input.refusals);
    return outcome.reason === "trip_prerequisite" && reason === "trip_prerequisite"
      ? { ok: false, reason, refusal: outcome.refusal, failedIndex: outcome.failedIndex }
      : { ok: false, reason, failedIndex: outcome.failedIndex };
  }
  await trackEvent({
    name: "booking_completed",
    source: "staff",
    partySize: outcome.bookings.length,
  });
  // Before the release goes out, so the waiver reads the age.
  for (const [index, booking] of outcome.bookings.entries()) {
    const dateOfBirth = input.members[index]?.dateOfBirth;
    // A record the name match left in doubt may be someone else.
    if (!dateOfBirth || booking.identityUnconfirmed) continue;
    await db
      .update(peopleWithRemoved)
      .set({ dateOfBirth })
      .where(
        and(
          eq(peopleWithRemoved.id, booking.personId),
          eq(peopleWithRemoved.shopId, input.shopId),
          isNull(peopleWithRemoved.dateOfBirth),
        ),
      );
  }
  const seats: Extract<SeatDiverResult, { ok: true }>[] = [];
  for (const booking of outcome.bookings) {
    seats.push(await seatConsequences(db, input, booking, { publish: false }));
  }
  await publishManifestEvent(db, input.shopId, input.tripId);
  return { ok: true, seats };
}

type SeatedBooking = {
  bookingId: string;
  personId: string;
  personName: string;
  identityUnconfirmed: boolean;
  dateRequestPartyComplete?: boolean;
};

/** One path for one diver and each party member: confirmation or waiver, course materials, the trail line and the manifest refresh. */
async function seatConsequences(
  db: AppDb,
  input: Omit<SeatDiverInput, "diver" | "refusals" | "participantType">,
  outcome: SeatedBooking,
  options: { publish?: boolean } = {},
): Promise<Extract<SeatDiverResult, { ok: true }>> {
  let waiver: SeatDiverWaiver = "not_needed";
  let waiverPath: string | undefined;
  let confirmation: SeatDiverConfirmation = "not_needed";
  const reached: SeatDiverChannel[] = [];
  const takeWaiver = (issued: IssueAndDeliverWaiverResult | null) => {
    waiver = waiverOutcome(issued);
    // A seat's own release has no token to hand over: the counter QR is the way.
    if (issued?.ok && issued.delivery !== "sent") {
      waiverPath = issued.path ?? (issued.token ? `/waivers/${issued.token}` : undefined);
    }
  };

  // A staff seating gets the confirmation an online booking gets, the waiver riding in it as its first step; when it cannot go, the waiver goes alone. A phone gets the ready link by text. A held seat is owed nothing until confirmed.
  const confirms =
    !outcome.identityUnconfirmed &&
    (await departureOwesConfirmation(db, input.shopId, input.tripId));
  if (confirms) {
    try {
      const step = await openJoinSignStep(db, input.shopId, outcome.bookingId);
      const delivery = await sendStaffSeatingConfirmation(db, input.shopId, outcome.bookingId, {
        signStep: step,
      });
      if (delivery?.status === "sent") reached.push("email");
      const mailedStep = delivery?.status === "sent" && delivery.carriedSignStep === true;
      // Apart from the mail, so one's failure never reads as the other's.
      const text = await textStaffSeatingConfirmation(db, input.shopId, outcome.bookingId, {
        tracked: delivery === null,
      }).catch((error: unknown) => {
        log("booking.staff_confirmation_text_failed", "error", {
          bookingId: outcome.bookingId,
          errorCode: error instanceof Error ? error.name : "unknown_error",
        });
        return { status: "not_sent" as const };
      });
      if (text.status === "sent") reached.push(text.channel);
      confirmation = reached.length > 0 ? "sent" : "not_sent";
      if (step) {
        const carried = mailedStep || text.status === "sent";
        const fallback = await settleJoinWaiverDelivery(db, {
          shopId: input.shopId,
          bookingId: outcome.bookingId,
          step,
          confirmationSent: carried,
          channel: mailedStep ? "email" : "sms",
        });
        if (carried) waiver = "sent";
        else takeWaiver(fallback);
      } else {
        // `issueWaiverOnJoin` tells "nothing owed" from "opening failed".
        takeWaiver(await issueWaiverOnJoin(db, input.shopId, outcome.bookingId));
      }
    } catch (error) {
      log("booking.staff_confirmation_failed", "error", {
        bookingId: outcome.bookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      // Only a throw before settling leaves it unsaid, and then nothing reached the diver.
      if (confirmation === "not_needed") confirmation = "not_sent";
      if (waiver === "not_needed") waiver = "failed";
    }
  } else {
    try {
      // Idempotent: a diver holding a link or signature is skipped.
      takeWaiver(await issueWaiverOnJoin(db, input.shopId, outcome.bookingId));
    } catch (error) {
      log("booking.waiver_on_join_failed", "error", {
        bookingId: outcome.bookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      waiver = "failed";
    }

    // Only when the course has learning materials (ADR 20261008-course-learning-materials). Best-effort.
    try {
      await sendCourseSeatConfirmation(db, input.shopId, outcome.bookingId);
    } catch (error) {
      log("booking.course_confirmation_failed", "error", {
        bookingId: outcome.bookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }

  // Named off the seat: the identity path submits no name, and a held seat reads as booked. Written here so no seating door can forget the captain's catch-up line.
  await recordSeatChange(db, {
    shopId: input.shopId,
    tripId: input.tripId,
    actorPersonId: input.actorPersonId,
    bookingId: outcome.bookingId,
    code: activityCode(input.entry),
  });

  // A counter seating lands while a captain walks to the boat (ADR 20260804-manifest-web-push). Best-effort, after the booking.
  if (options.publish !== false) await publishManifestEvent(db, input.shopId, input.tripId);

  return {
    ok: true,
    bookingId: outcome.bookingId,
    personId: outcome.personId,
    personName: outcome.personName,
    waiver,
    waiverPath,
    confirmation,
    reached,
    identityUnconfirmed: outcome.identityUnconfirmed,
    dateRequestPartyComplete: outcome.dateRequestPartyComplete,
  };
}

async function departureOwesConfirmation(
  db: AppDb,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
): Promise<boolean> {
  const [row] = await db
    .select({ startsAt: trips.startsAt })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId)))
    .limit(1);
  return !hasSailed(mustExist(row, "the departure just booked").startsAt, now);
}

export type { MoveBookingRefusal as MoveSeatRefusal } from "@/db/bookings/bookings";

export type MoveSeatResult =
  | Exclude<MoveBookingOutcome, { ok: true }>
  | (Extract<MoveBookingOutcome, { ok: true }> & {
      waiver: SeatDiverWaiver;
      notice: "told" | "failed" | "skipped";
      flySafe: FlySafeCorrectionOutcome | "failed";
    });

/** Move a booked seat (ADR 20261013-staff-move-a-seat): one transaction (`moveBooking`), then a waiver if owed, the new-time notice and both manifests refreshed. Best-effort after commit. */
export async function moveSeat(
  db: AppDb,
  input: {
    shopId: string;
    fromTripId: string;
    toTripId: string;
    bookingId: string;
    actorPersonId: string;
  },
  notices: SendRescheduleNoticesOptions = {},
): Promise<MoveSeatResult> {
  const moved = await moveBooking(db, input);
  if (!moved.ok) return moved;
  const result = await afterSeatMoved(db, input, moved, notices);
  await publishManifestEvent(db, input.shopId, moved.fromTripId);
  await publishManifestEvent(db, input.shopId, moved.toTripId);
  return result;
}

export type MovePartyResult =
  | { ok: false; bookingId: string; outcome: Extract<MoveBookingOutcome, { ok: false }> }
  | { ok: true; seats: (Extract<MoveSeatResult, { ok: true }> & { bookingId: string })[] };

/** All or nobody (`moveParty`); then each person once what a single moved seat gets, and both manifests once. */
export async function moveParty(
  db: AppDb,
  input: {
    shopId: string;
    fromTripId: string;
    toTripId: string;
    leadBookingId: string;
    actorPersonId: string;
  },
  notices: SendRescheduleNoticesOptions = {},
): Promise<MovePartyResult> {
  const moved = await moveWholeParty(db, input);
  if (!moved.ok) return moved;
  const seats: Extract<MovePartyResult, { ok: true }>["seats"] = [];
  for (const seat of moved.moved) {
    const result = await afterSeatMoved(db, { ...input, bookingId: seat.bookingId }, seat, notices);
    seats.push({ ...result, bookingId: seat.bookingId });
  }
  await publishManifestEvent(db, input.shopId, input.fromTripId);
  await publishManifestEvent(db, input.shopId, input.toTripId);
  return { ok: true, seats };
}

async function afterSeatMoved(
  db: AppDb,
  input: { shopId: string; bookingId: string },
  moved: Extract<MoveBookingOutcome, { ok: true }>,
  notices: SendRescheduleNoticesOptions,
) {
  const movedAt = notices.now ?? nowDate();

  let waiver: SeatDiverWaiver;
  try {
    waiver = waiverOutcome(await issueWaiverOnJoin(db, input.shopId, input.bookingId));
  } catch (error) {
    log("booking.waiver_on_join_failed", "error", {
      bookingId: input.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    waiver = "failed";
  }

  let notice: "told" | "failed" | "skipped";
  try {
    notice = await sendSeatMoveNotice(
      db,
      {
        shopId: input.shopId,
        bookingId: input.bookingId,
        fromTripId: moved.fromTripId,
        movedAt,
      },
      notices,
    );
  } catch (error) {
    log("booking.seat_move_notice_failed", "error", {
      bookingId: input.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    notice = "failed";
  }

  let flySafe: FlySafeCorrectionOutcome | "failed";
  try {
    flySafe = await correctFlySafeForPerson(db, {
      shopId: input.shopId,
      personId: moved.personId,
      now: movedAt,
      emailProvider: notices.emailProvider,
    });
  } catch (error) {
    log("booking.fly_safe_correction_failed", "error", {
      bookingId: input.bookingId,
      errorCode: error instanceof Error ? error.name : "unknown_error",
    });
    flySafe = "failed";
  }

  return { ...moved, waiver, notice, flySafe };
}
