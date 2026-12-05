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
import { people, trips } from "@/db/schema/index";
import { type SendRescheduleNoticesOptions, sendSeatMoveNotice } from "@/db/trips/trip-rescheduled";
import { liveTrip } from "@/db/trips/trips";
import {
  type IssueAndDeliverWaiverResult,
  issueWaiverOnJoin,
  openJoinSignStep,
  settleJoinWaiverDelivery,
} from "@/db/waivers/waiver-issue";
import type { ParticipantType } from "@/lib/bookings/participant-types";
import type { TripAdmissionRefusal } from "@/lib/bookings/trip-admission";
import { trackEvent } from "@/lib/platform/analytics";
import { log } from "@/lib/platform/log";
import { nowDate } from "@/lib/time/clock";
import { hasSailed } from "@/lib/trips/trips";
import { textStaffSeatingConfirmation } from "./seat-confirmation-text";

/**
 * Seating a diver has never been just the booking row. Every staff door that
 * puts someone on a boat owes the same four consequences: the transaction
 * (`createBooking`), the waiver the trip may require, the trip's activity
 * trail, and the analytics event. Five doors used to write those four things
 * out by hand — the trip roster's hand entry, its returning-diver picker, and the diver record's "book on an upcoming
 * trip" — and they had drifted: the picker skipped the activity log, and the
 * diver record skipped *both* the activity log and the waiver, so a diver
 * booked from their own record silently never got a waiver email and showed up
 * at the dock unsigned.
 *
 * `seatDiver` is the one consequence path. A door decides *who* and *which
 * trip*; the differences that are real (the counter collects no email, and
 * deliberately shows one blunt refusal instead of four course-specific ones)
 * are explicit parameters, not a second implementation.
 */

type BookingRefusalReason = Exclude<BookingOutcome, { ok: true }>["reason"];

/**
 * Why a seating did not happen. Codes, never sentences — each surface maps
 * these to its own words (docs ADR 20260731-domain-layer-copy-leaks).
 *
 * `unavailable` is the collapsed refusal a `coarse` caller gets in place of
 * the course-specific gates. It exists as its own code rather than reusing
 * `trip_unavailable` so a caller's notice map can still say something true:
 * the boat may be perfectly available and the *diver* is what does not fit.
 */
export type SeatDiverRefusal = BookingRefusalReason | "unavailable";

/**
 * How the trip's activity trail describes the seating. Same event either way;
 * the crew reading the feed at the dock cares which door it came through.
 */
export type SeatDiverEntry = "roster" | "dock";

/**
 * How much of a refusal a surface repeats back.
 *
 * `specific` keeps every gate distinct — the trip page is where somebody
 * investigates *why* a diver bounced. `coarse` collapses the course gates
 * (prerequisite, ratio, unstaffed, minimum age) into one honest "not
 * available" so the counter is not asked to distinguish four rare cases with
 * a queue waiting; the trip page still holds the specific reason. That
 * collapse is a deliberate product choice, so it is a parameter here rather
 * than a per-door reimplementation of the same switch.
 */
export type SeatDiverRefusalDetail = "specific" | "coarse";

/** Who is being seated: a diver already on file, or a name typed at the desk. */
export type SeatDiverPerson =
  /**
   * `fromNameMatch` mirrors `BookingPerson`'s field of the same name and is
   * spread straight into `createBooking` below: it carries the name the
   * staffer typed into the counter's "is this the same diver?" prompt, and
   * that booking decides from the name whether the seat is
   * identity-unconfirmed (issue #1556). A door seating a diver picked from
   * a search list passes no `fromNameMatch`, and its seat lands released by
   * decision (H-20260916-unconfirmed-identity-withhold-cost, issue #1790; `BookingPerson.fromNameMatch`).
   */
  | { personId: string; fromNameMatch?: { typedName: string } }
  | { fullName: string; email?: string; phone?: string; freshPerson?: FreshPersonDetails };

export type SeatDiverInput = {
  shopId: string;
  tripId: string;
  /** Explicit date request answered by this seat, never inferred by identity. */
  dateRequestInterestId?: string;
  /** The staff member doing it — attributed on the activity trail. */
  actorPersonId: string;
  diver: SeatDiverPerson;
  entry: SeatDiverEntry;
  refusals: SeatDiverRefusalDetail;
  /**
   * What the seat is for (ADR 20261007-participant-types). Absent is a
   * diver's, as every door seated before the type existed. Staff may seat a
   * snorkeler or a rider whether or not the public form sells that seat; the
   * booking transaction still holds the boat, the divers-only limit and the
   * no-non-divers-on-a-course rule.
   */
  participantType?: ParticipantType;
};

/**
 * What became of the waiver-on-join attempt — reported at the granularity a
 * staffer acts on, because the door's success notice is the only place the
 * difference ever surfaces.
 *
 * - `not_needed` — no waiver was owed: the trip gates none, or the diver is
 *   already covered by a current signature (sign-once). `issueWaiverOnJoin`
 *   decides; this only reports.
 * - `sent` — a link was issued *and* the email actually left the building.
 * - `not_delivered` — a link exists but nothing was mailed: no address on file
 *   (a name-only add, the normal case at the desk), no provider configured, a rejected test recipient, a
 *   provider error. Staff must hand the link over themselves.
 * - `failed` — the link could not be issued at all.
 *
 * The distinction is the whole point of this type. It used to be a boolean
 * cast of `issueWaiverOnJoin`'s result, which made every one of those outcomes
 * read as "issued" — so the no-email add, the *normal* case, told
 * the staffer a waiver was on its way while the diver's readiness sat waiting
 * for a signature that nobody had been asked for.
 *
 * Never fatal: a diver keeps their seat no matter which of these it is.
 */
export type SeatDiverWaiver = "not_needed" | "sent" | "not_delivered" | "failed";

/**
 * Whether the diver was sent the booking confirmation (fourth UX review,
 * item 3), so the door can say "Their confirmation is on its way."
 *
 * - `sent` — the departure has not sailed, and the confirmation (with the waiver
 *   riding in it when one was owed) went out by at least one channel
 *   (`SeatDiverResult.reached` says which).
 * - `not_sent` — it was owed and could not go: no address and no number a
 *   text can reach, no provider, a provider error. The door's ordinary notice
 *   stands.
 * - `not_needed` — a departure that has sailed, or a held seat, which is owed
 *   nothing until its identity is confirmed (#2125).
 */
export type SeatDiverConfirmation = "sent" | "not_sent" | "not_needed";

/**
 * A way the seat's confirmation and ready link reached the diver ("Try it
 * Saturday", item 3): their email, and a text by SMS or the shop's own
 * WhatsApp. A door names them ("links went out by email and text to …").
 */
export type SeatDiverChannel = "email" | "sms" | "whatsapp";

export type SeatDiverResult =
  | {
      ok: true;
      bookingId: string;
      personId: string;
      personName: string;
      waiver: SeatDiverWaiver;
      confirmation: SeatDiverConfirmation;
      /**
       * Every channel the confirmation reached the diver on, email first;
       * empty when nothing went out. Non-empty exactly when `confirmation` is
       * `sent`.
       */
      reached: SeatDiverChannel[];
      /** Whether all active seats in the date-request offer are linked. */
      dateRequestPartyComplete?: boolean;
      /**
       * The release link to hand over when `waiver` is `not_delivered` — the
       * bearer path the crew can open on their own phone for the person in
       * front of them to sign. Absent whenever nothing is owed or it went by
       * email.
       */
      waiverPath?: string;
      /**
       * The seat is held: `createBooking` attached it to an existing person on
       * something short of proof and stamped `identityUnconfirmedAt`, so the
       * boarding gate refuses it until a staffer confirms the identity
       * (H-20260724-one-person-per-email, issue #1556).
       *
       * Carried out to the door for the same reason `waiver` is: this is the
       * one fact a plain "Added" hides, and the staffer otherwise meets it as
       * a check-in refusal later, with the diver at the counter.
       */
      identityUnconfirmed: boolean;
    }
  | {
      ok: false;
      reason: SeatDiverRefusal;
      /**
       * The `trip_prerequisite` refusal's structured detail — which requirement
       * failed and what the diver holds — carried through rather than dropped.
       *
       * It used to stop here: `createBooking` returned it, `seatDiver` kept only
       * the code, and every staff surface rendered one static sentence that
       * could not tell "their Deep card isn't on file" (add the card) from
       * "they are not an Advanced diver" (no card to add — that's a course).
       * The second reading is the dangerous one: it points a staffer at the
       * certifications form as the way past a safety gate, and a hand-entered
       * card clears admission on the very next attempt (H-20260725-two-findings-dive-domain).
       *
       * Absent for every other refusal, and absent whenever a `coarse` surface
       * collapsed this one — the counter's deliberately blunt vocabulary must
       * not grow a specific reason through the back door.
       */
      refusal?: TripAdmissionRefusal;
    };

/**
 * Which line the trail gets. The words are picked where the trail is rendered
 * (issue #1655) — this only says which sentence; `recordSeatChange` reads the
 * name off the seat.
 */
function activityCode(entry: SeatDiverEntry): SeatChangeCode {
  switch (entry) {
    // A rider the crew added at the boat (`src/features/boarding/dock-rider.ts`).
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

/**
 * Read `issueWaiverOnJoin`'s real result rather than its truthiness.
 *
 * `null` is "nothing was owed". Everything else is an
 * `IssueAndDeliverWaiverResult`, and only `delivery: "sent"` means a diver
 * actually received something — `no_email`, `unconfigured`, `test_recipient`,
 * and `failed` all mean a link exists that only staff can hand over
 * (`WaiverDelivery`, src/db/waivers/waiver-issue.ts). `already_completed` reaches here
 * as a refusal but is not a problem: the diver's signature is already on file,
 * which is the same nothing-to-do as `null`.
 */
function waiverOutcome(result: IssueAndDeliverWaiverResult | null): SeatDiverWaiver {
  if (!result) return "not_needed";
  if (!result.ok) return result.reason === "already_completed" ? "not_needed" : "failed";
  return result.delivery === "sent" ? "sent" : "not_delivered";
}

/**
 * Put one diver on one trip, with every consequence a staff seating owes.
 *
 * The booking itself stays exactly one transaction (`createBooking`); the
 * consequences that follow are best-effort by design and run after it commits,
 * in the order a person would want them: the seat is real, then the waiver
 * goes out, then the trail records who did it. A waiver delivery failure is
 * caught and reported, never thrown — a diver keeps their seat even when the
 * mail provider is down.
 */
export async function seatDiver(db: AppDb, input: SeatDiverInput): Promise<SeatDiverResult> {
  const outcome = await createBooking(db, {
    actor: "staff",
    shopId: input.shopId,
    tripId: input.tripId,
    dateRequestInterestId: input.dateRequestInterestId,
    participantType: input.participantType ?? "diver",
    ...input.diver,
  });
  if (!outcome.ok) {
    await trackEvent({ name: "booking_blocked", source: "staff", reason: outcome.reason });
    const reason = collapse(outcome.reason, input.refusals);
    // Only when the collapse left the specific code standing: a `coarse`
    // surface asked for one blunt answer, and detail attached to
    // `unavailable` would contradict the sentence it renders.
    return outcome.reason === "trip_prerequisite" && reason === "trip_prerequisite"
      ? { ok: false, reason, refusal: outcome.refusal }
      : { ok: false, reason };
  }
  await trackEvent({ name: "booking_completed", source: "staff", partySize: 1 });

  return seatConsequences(db, input, outcome);
}

/** What every party member carries, whoever they are. */
type SeatPartyMemberFacts = {
  /** The row's "Under 18" tick: a parent or guardian co-signs this seat's release. */
  minor: boolean;
  /** The row's "Coming as" (ADR 20261007-participant-types); absent is a diver. */
  participantType?: ParticipantType;
  /**
   * A date of birth the counter asked for beside "Under 18", `YYYY-MM-DD`,
   * already checked by the caller. Written onto the person only where their
   * record has none: the counter never overwrites a date on file.
   */
  dateOfBirth?: string;
};

/**
 * One person on the new-diver form's party rows (fifth loop, item 9): a name
 * typed for somebody new, or the record the staffer picked for that row from
 * the on-file prompt, with the name they had typed for it (`typedName`, which
 * the booking compares the way the single add's prompt does, issue #1556).
 */
export type SeatPartyMember = SeatPartyMemberFacts &
  ({ fullName: string; email?: string; phone?: string } | { personId: string; typedName: string });

export type SeatPartyResult =
  | { ok: true; seats: Extract<SeatDiverResult, { ok: true }>[] }
  | (Extract<SeatDiverResult, { ok: false }> & {
      /** Which member the party was refused on, so the form can point at that row. */
      failedIndex: number;
    });

/**
 * **A family on the boat in one pass** (fifth loop, item 9). Every
 * member is booked in one all-or-nothing transaction (`createBookingParty`):
 * the counter never leaves two of four seated and the other two refused, and
 * capacity is checked for the whole party at once. Each seat past the first
 * leads back to the first, which is how a party is a party everywhere else.
 *
 * An "Under 18" tick is the seat's `minor_declared_at`, the same fact the
 * public party form writes, so the release asks a parent or guardian to sign
 * with them and boarding waits for both (`guardianSignatureRequired`). It
 * gates nothing at the counter. After the commit each seat is owed exactly
 * what one walk-in is (`seatConsequences`), and the manifest refreshes once.
 */
export async function seatParty(
  db: AppDb,
  input: Omit<SeatDiverInput, "diver"> & { members: readonly SeatPartyMember[] },
): Promise<SeatPartyResult> {
  const outcome = await createBookingParty(
    db,
    input.members.map((member) => ({
      actor: "staff" as const,
      shopId: input.shopId,
      tripId: input.tripId,
      participantType: member.participantType ?? input.participantType ?? "diver",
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
  // Before the release goes out, so the waiver reads the age the counter asked.
  for (const [index, booking] of outcome.bookings.entries()) {
    const dateOfBirth = input.members[index]?.dateOfBirth;
    // A record the name match left in doubt may be someone else; nothing typed lands on it.
    if (!dateOfBirth || booking.identityUnconfirmed) continue;
    await db
      .update(people)
      .set({ dateOfBirth })
      .where(
        and(
          eq(people.id, booking.personId),
          eq(people.shopId, input.shopId),
          isNull(people.dateOfBirth),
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

/** What a booking that just committed hands its consequences: who sits where. */
type SeatedBooking = {
  bookingId: string;
  personId: string;
  personName: string;
  identityUnconfirmed: boolean;
  dateRequestPartyComplete?: boolean;
};

/**
 * **Every consequence a staff seating owes, after the seat commits**: the
 * confirmation or the waiver, the course materials, the trail line (which the
 * catch-up strip reads too) and the manifest refresh. One path for one diver (`seatDiver`) and for each
 * member of a party (`seatParty`), so a family seated together is owed exactly
 * what four walk-ins were.
 */
async function seatConsequences(
  db: AppDb,
  input: Omit<SeatDiverInput, "diver" | "refusals">,
  outcome: SeatedBooking,
  options: { publish?: boolean } = {},
): Promise<Extract<SeatDiverResult, { ok: true }>> {
  let waiver: SeatDiverWaiver = "not_needed";
  let waiverPath: string | undefined;
  let confirmation: SeatDiverConfirmation = "not_needed";
  const reached: SeatDiverChannel[] = [];
  const takeWaiver = (issued: IssueAndDeliverWaiverResult | null) => {
    waiver = waiverOutcome(issued);
    // A seat's own release has no token to hand over (its link is the
    // holder's thread link, issue #2743): the counter QR is the way to sign it.
    if (issued?.ok && issued.delivery !== "sent") {
      waiverPath = issued.path ?? (issued.token ? `/waivers/${issued.token}` : undefined);
    }
  };

  // **A staff seating gets the confirmation an online booking gets** (fourth
  // UX review, item 3): a phone booking (the 1:30 booked at 9 AM included), a
  // seat from a date request, a regular put on next Saturday. The waiver
  // rides in it as its first step, the way `bookSpot`'s does, so one seating
  // is still one email; when the confirmation cannot go, the waiver goes on
  // its own the old way. The counter confirms too: inside the arrivals window
  // the door cannot tell a diver at the desk from a same-day phone booking, and
  // a diver with no address is simply not mailed. A diver with a phone is
  // also texted their ready link ("Try it Saturday", item 3), so a phone-only
  // seat is no longer owed a QR at the desk. A held seat is owed nothing until
  // its identity is confirmed (#2125).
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
      // The step went out by email only if the mail carried it (`carriedSignStep`).
      const mailedStep = delivery?.status === "sent" && delivery.carriedSignStep === true;
      // Apart from the mail, so a text that throws never reads as a failed
      // mail, and the other way round. The text's link is the seat's readiness
      // link, which carries the Sign step.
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
        // No release opened: nothing was owed, or opening failed. The join-send
        // tells the two apart and reports which.
        takeWaiver(await issueWaiverOnJoin(db, input.shopId, outcome.bookingId));
      }
    } catch (error) {
      log("booking.staff_confirmation_failed", "error", {
        bookingId: outcome.bookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      // Only a throw before the confirmation was settled leaves it unsaid, and
      // nothing has reached the diver then: the text's own failure is caught.
      if (confirmation === "not_needed") confirmation = "not_sent";
      if (waiver === "not_needed") waiver = "failed";
    }
  } else {
    try {
      // Uses the resolved booking, so a returning diver picked by identity gets
      // the same waiver-on-join a hand-entered walk-in does. Idempotent: a
      // diver already holding a link or a signature is skipped, not re-sent.
      takeWaiver(await issueWaiverOnJoin(db, input.shopId, outcome.bookingId));
    } catch (error) {
      log("booking.waiver_on_join_failed", "error", {
        bookingId: outcome.bookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
      waiver = "failed";
    }

    // A course student seated for today still hears what to work through, the
    // same confirmation a self-booked student gets, sent only when the course
    // carries learning materials (ADR 20261008-course-learning-materials).
    // Best-effort like the waiver: the seat stands whatever the mail does.
    try {
      await sendCourseSeatConfirmation(db, input.shopId, outcome.bookingId);
    } catch (error) {
      log("booking.course_confirmation_failed", "error", {
        bookingId: outcome.bookingId,
        errorCode: error instanceof Error ? error.name : "unknown_error",
      });
    }
  }

  // Named off the seat rather than whatever was typed: the identity path
  // submits no name at all, and a held seat reads as it was booked (issue
  // #2128). After the seat commits, not inside it: `createBooking` is every
  // door's insert, and this is the one consequence path for staff seating.
  //
  // The same line is "Lina Costa took a seat." on the manifest's catch-up
  // strip (issues #1202, #2701): written here rather than at any of the four
  // seating surfaces, so a call site cannot forget it and leave a captain
  // reading a roster with a name on it nobody told them about.
  await recordSeatChange(db, {
    shopId: input.shopId,
    tripId: input.tripId,
    actorPersonId: input.actorPersonId,
    bookingId: outcome.bookingId,
    code: activityCode(input.entry),
  });

  // A diver just appeared on the roster. This is the archetypal change that
  // lands *while a captain is walking to the boat* — a diver seated at the
  // counter — so it is exactly what the manifest's refresh triggers exist for
  // (ADR 20260804-manifest-web-push). Best-effort and never thrown, like every
  // other call to it, and deliberately after the booking and its side effects
  // rather than inside them.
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

/**
 * Whether a staff seating on this departure is a booking to confirm: any
 * departure that has not sailed, whichever door seated it.
 */
async function departureOwesConfirmation(
  db: AppDb,
  shopId: string,
  tripId: string,
  now: Date = nowDate(),
): Promise<boolean> {
  const [row] = await db
    .select({ startsAt: trips.startsAt })
    .from(trips)
    .where(and(eq(trips.id, tripId), eq(trips.shopId, shopId), liveTrip()))
    .limit(1);
  return Boolean(row) && !hasSailed(row.startsAt, now);
}

export type { MoveBookingRefusal as MoveSeatRefusal } from "@/db/bookings/bookings";

export type MoveSeatResult =
  | Exclude<MoveBookingOutcome, { ok: true }>
  | (Extract<MoveBookingOutcome, { ok: true }> & {
      waiver: SeatDiverWaiver;
      /** Whether the diver heard the new time: `skipped` when it did not change. */
      notice: "told" | "failed" | "skipped";
      /** A correction may be owed independently of the time-change notice. */
      flySafe: FlySafeCorrectionOutcome | "failed";
    });

/**
 * **Move a booked seat to another departure, with every consequence a seating
 * owes** (ADR 20261013-staff-move-a-seat). The move itself is one transaction
 * (`moveBooking`); after it commits, in the order a person would want: the new
 * departure's waiver if it asks for one the seat does not hold, the diver told
 * the new time, and both manifests refreshed. Both trails' lines are written
 * inside the move itself. Each consequence is
 * best-effort: the seat has moved whatever the mail does.
 */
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

/**
 * **Move a whole party, with every consequence each person is owed** (#2556).
 * The move is one transaction (`moveParty`: all or nobody); after it commits,
 * each person gets exactly what a single moved seat gets, **once**: their own
 * waiver, their own new-time notice, their own fly-safe correction. Both
 * manifests are refreshed once, not once per seat. Each consequence is
 * best-effort, as for one seat: the party has moved whatever the mail does.
 */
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

/** What one moved seat is owed once it has moved, whoever moved it: waiver, new-time notice, fly-safe. */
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
