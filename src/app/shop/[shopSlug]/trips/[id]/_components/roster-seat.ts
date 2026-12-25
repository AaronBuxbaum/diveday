import type { PaymentMarkFacts } from "@/features/money/payment-marks";
import { depthWarningOrNull } from "@/i18n/depth-labels";
import { identityReasonText } from "@/i18n/identity-check-labels";
import { readinessBlockerText } from "@/i18n/readiness-labels";
import { depthAdvisoryIn } from "@/lib/boarding/findings";
import { owedBeforeHandMark } from "@/lib/money/payment-marks";
import {
  isCapturedPaymentStatus,
  type PaymentStatusValue,
  paymentSourceLine,
} from "@/lib/money/payment-source";
import { ageOnDate, birthdayCallout, isMinorOnDate } from "@/lib/people/age";
import { guardianSignatureOf, guardianSignatureRequired } from "@/lib/people/guardian";
import { heldSeatBlockers } from "@/lib/people/identity-match";
import { checkDrysuitCard } from "@/lib/safety/drysuit-card";
import { formatDateTimeTz, formatMoneyCents, formatShortDate } from "@/lib/time/format";
import { cachedListFormat } from "@/lib/time/intl-cache";
import { flaggedMedicalPrompts } from "@/lib/waivers/medical";
import type { RosterRowContext } from "./RosterRow";
import { rosterSeatWaiver, seatMoveForRow } from "./roster-model";
import type { RosterEntry } from "./types";

function paymentMarkForSeat(
  markFacts: PaymentMarkFacts | null,
  paymentStatus: string | null | undefined,
  paymentSourceCode: ReturnType<typeof paymentSourceLine>,
  bookingId: string,
  markCurrency: string,
  locale: string,
  t: RosterRowContext["t"],
  paymentMarkRetry: RosterRowContext["rows"]["paymentMarkRetry"],
) {
  const paidOnlyExtras = markFacts?.paidOnlyExtras ?? false;
  const partlyRefundedFare = paymentStatus === "partly_refunded" && !paidOnlyExtras;
  const owedCents = partlyRefundedFare ? null : owedBeforeHandMark(paymentStatus, markFacts);
  return {
    paymentEntryId: markFacts?.paymentEntryId ?? null,
    handHeldCents: markFacts?.handHeldCents ?? 0,
    owedCents,
    amountCents: partlyRefundedFare ? null : (owedCents ?? markFacts?.mark?.amountCents ?? null),
    currency: markCurrency,
    locale,
    // On a deposit, the field opens on the balance; the hint says that is
    // what it is, so a staffer taking a different figure knows what is left.
    balanceHint:
      paymentStatus !== "deposit_paid" && !paidOnlyExtras
        ? null
        : markFacts?.depositUnrecorded
          ? t("trips.roster.paymentDepositUnrecorded")
          : markFacts?.balanceOwedCents
            ? t("trips.roster.paymentBalanceOwed", {
                amount: formatMoneyCents(markFacts.balanceOwedCents, markCurrency, locale),
              })
            : null,
    handMarkRefused:
      paymentSourceCode === "package" ||
      paymentSourceCode === "credit" ||
      paymentSourceCode === "credit_returned" ||
      ((paymentSourceCode === "online" ||
        (paymentSourceCode === "mixed" && markFacts?.onlineHeldCents !== 0)) &&
        paymentStatus !== "deposit_paid" &&
        !paidOnlyExtras),
    retry: paymentMarkRetry?.bookingId === bookingId ? paymentMarkRetry : null,
  };
}

/**
 * The course session's own acts on a seat, handed through as they came: the
 * next step, the processed card, materials, the referral papers (loop 5, row
 * 10), the eLearning check and the paper course form.
 */
function courseSeatActions(actions: RosterRowContext["actions"]) {
  const {
    saveCourseNextStepAction,
    markCardProcessedAction,
    setCourseMaterialsDoneAction,
    setCourseStepDoneAction,
    setElearningCodeAction,
    referralStudentAction,
    elearningCheckAction,
    recordPaperCourseFormAction,
  } = actions;
  return {
    saveCourseNextStepAction,
    markCardProcessedAction,
    setCourseMaterialsDoneAction,
    setCourseStepDoneAction,
    setElearningCodeAction,
    referralStudentAction,
    elearningCheckAction,
    recordPaperCourseFormAction,
  };
}

/** A row's blockers, each in its own sentence. */
function rowBlockerTexts(
  readiness:
    | { status: string; blockers: Parameters<typeof heldSeatBlockers>[0] }
    | undefined
    | null,
  seat: {
    t: RosterRowContext["t"];
    bookedAs: string | null;
    fullName: string;
    reachable: boolean;
  },
) {
  const { t } = seat;
  if (!readiness || readiness.status === "ready") return [];
  return heldSeatBlockers(readiness.blockers).map((blocker) => ({
    blocker,
    text:
      blocker.code === "identity_unconfirmed"
        ? identityReasonText(
            t,
            { bookedAs: seat.bookedAs },
            seat.fullName,
            readinessBlockerText(t, blocker),
          )
        : blocker.code === "waiver_pending" && !seat.reachable
          ? t("trips.roster.waiverNothingSent")
          : readinessBlockerText(t, blocker),
  }));
}

/**
 * **What one seat on the guests ledger knows about itself**, read once from the row's context: its
 * readiness, waiver, identity hold, the particulars a held seat withholds, and the actions it can
 * take.
 */
// length-ok: over the limit when the rule was set
export function rosterSeat(entry: RosterEntry, settled: boolean, context: RosterRowContext) {
  const settledRow = settled;
  const { booking, person } = entry;
  const {
    t,
    trip,
    rows,
    actions,
    arrival,
    sharedAdvisoryTexts,
    waiverControls: WAIVER_CONTROLS,
    refundEligible,
    signedToday,
    offersCreateOrder,
    record,
    recordBelow,
    readyBelow,
  } = context;
  const {
    shopSlug,
    shopTimezone,
    locale,
    tripId,
    tripDate,
    requiresPayment,
    cancellationDeadline,
    mayWriteOffPayment,
    shopRentalItems,
    splitAsksDateOfBirth = false,
    certifyDefaultLevel = null,
    courseHasMaterials = false,
    courseSteps = [],
    elearningCodes = null,
    courseMaterialsOpen = false,
  } = trip;
  const {
    readinessByBooking,
    waiverByBooking,
    rentalFitByBooking,
    nitroxByBooking,
    notesByBooking,
    courseNextStepByBooking,
    elearningQueryByBooking,
    elearningChecksOff,
    courseMaterialsDoneByPerson,
    courseProgressByPerson,
    issuedCardByPerson,
    sameNameHeldSeats,
    sameNamePeople,
    dependentCharters,
    heldSeatLastDiveDay,
    packageDivesByBooking,
    paymentMarksByBooking,
    aboardAtSea,
    keepOpenBookingId,
    paymentMarkRetry,
    partyPreview,
    namesakeRefusedBookingId,
    participantTypeCertBookingId,
  } = rows;
  const {
    markRosterWaiverInPersonAction,
    markPaymentAction,
    previewPartyPaymentAction,
    markPartyPaidAction,
    removeBookingAction,
    setParticipantTypeAction,
    confirmIdentityAction,
    splitIdentityAction,
    repointIdentityAction,
    sendNewWaiverAction,
    addNoteAction,
    deleteNoteAction,
    saveEmergencyContactAction,
    certifyDiverAction,
    updatePickupAction,
    updateDietaryNoteAction,
    moveSeat,
  } = actions;
  // A course student whose learning materials nobody has marked done (ADR
  // 20261008-course-learning-materials).
  const materialsDone =
    courseMaterialsDoneByPerson?.get(person.id) ??
    (booking.courseMaterialsDoneAt ? { at: booking.courseMaterialsDoneAt, byName: null } : null);
  // Which outline steps this student has been ticked through, each with its own "Nov 5 · Ana"
  // line once done. The shop's word: nothing in readiness or boarding reads it.
  const courseProgress = courseSteps.map((title) => {
    const done = courseProgressByPerson?.get(person.id)?.get(title);
    const date = done ? formatShortDate(done.at, locale, shopTimezone) : null;
    return {
      title,
      doneLine: done && date ? (done.byName ? `${date} · ${done.byName}` : date) : null,
    };
  });
  const materialsPending = courseHasMaterials && courseMaterialsOpen && !materialsDone;
  const seatRow = readinessByBooking.get(booking.id);
  const readiness = seatRow?.readiness;
  const paymentStatus = seatRow?.paymentStatus;
  const paymentSourceCode = paymentSourceLine(
    paymentStatus,
    seatRow?.paymentProvider,
    seatRow?.paidByHandToo ?? false,
  );
  // The Paid mark's own record (batch 6 item 1): a counter payment says how
  // much, how, and who took it, where it used to say only "at the counter".
  const markFacts = paymentMarksByBooking?.get(booking.id) ?? null;
  const markCurrency =
    markFacts?.paymentCurrency ?? markFacts?.shopCurrency ?? markFacts?.mark?.currency ?? "usd";
  const paymentMark = paymentMarkForSeat(
    markFacts,
    paymentStatus,
    paymentSourceCode,
    booking.id,
    markCurrency,
    locale,
    t,
    paymentMarkRetry,
  );
  // Party payment is offered on the lead while two or more seats owe and
  // none was paid online; the server refuses those payments too.
  const partySeats = rows.roster.filter(
    (partySeat) =>
      partySeat.booking.id === booking.id || partySeat.booking.partyLeadBookingId === booking.id,
  );
  const partyOwing = partySeats.filter(
    (partySeat) => (paymentMarksByBooking?.get(partySeat.booking.id)?.balanceOwedCents ?? 0) > 0,
  );
  const partyOwedCents = partyOwing.reduce(
    (sum, partySeat) =>
      sum + (paymentMarksByBooking?.get(partySeat.booking.id)?.balanceOwedCents ?? 0),
    0,
  );
  const partyPay =
    requiresPayment &&
    partyOwing.length >= 2 &&
    !partyOwing.some((partySeat) => readinessByBooking.get(partySeat.booking.id)?.paymentProvider)
      ? {
          seatCount: partyOwing.length,
          owed: formatMoneyCents(partyOwedCents, markCurrency, locale),
          currency: markCurrency,
          locale,
          preview: partyPreview?.leadBookingId === booking.id ? partyPreview : null,
        }
      : null;
  const paymentSource = paymentSourceText(paymentSourceCode, markFacts, locale, t);
  const currentWaiver = waiverByBooking.get(booking.id)?.waiver ?? null;
  // **The seat's waiver word is the diver record's** (`seatWaiverStanding`): a release the diver
  // outlived reads lapsed, a minor's solo signature reads guardian-missing, and a retired refusal
  // still governs the seat (its reason line stays) while the control speaks for the fresh release
  // the seat now carries: sent, expired, lapsed against changed terms, or not yet
  // (`retireMedicalRefusal`).
  const seatWaiver = rosterSeatWaiver(seatRow, currentWaiver);
  const waiverStatus = seatWaiver.standing;
  const { refusalRetired } = seatWaiver;
  // An email or a text can reach the seat.
  const reachable =
    Boolean(booking.deliveryEmail ?? person.email) || rows.textableBookings.has(booking.id);
  const waiverControl =
    !reachable && seatWaiver.control === "awaiting_signature"
      ? WAIVER_CONTROLS.none
      : WAIVER_CONTROLS[seatWaiver.control];
  const nitrox = nitroxByBooking.get(booking.id);
  // Either signal holds the seat, so a readiness read that failed closed (and so raised no
  // identity blocker) still withholds.
  const identityUnconfirmed =
    Boolean(booking.identityUnconfirmedAt) ||
    Boolean(readiness?.blockers.some((blocker) => blocker.code === "identity_unconfirmed"));
  /**
   * **The flag gates disclosure as well as boarding**. This seat attached itself to an existing
   * person on a guess
   * — a name tapped off the counter's trigram prompt (H-20260724-one-person-per-email) — and
   * everything the roster knows
   * about that person is then a fact about *somebody*, not provably about
   * whoever is standing at the counter. Until a staffer confirms it, one
   * mis-tap would otherwise print a real diver's flagged medical answers,
   * date of birth, emergency contact and rental sizes under a stranger's
   * name, to whoever reads the roster.
   *
   * What stays is the **state of the seat** — its blockers, its readiness
   * word, its payment, the confirm control — because a seat nobody can board
   * still has to say so. What waits is the **particulars of the person**.
   * Confirming reveals all of it in the same render.
   *
   * Deliberately *not* gated: `requiresGuardian` below. That one is a gate,
   * not a line of text — suppressing it would let a staffer record a paper
   * waiver for a minor with no guardian co-signature (ADR
   * 20260907-guardian-co-signature), which is the wrong direction entirely.
   */
  const showsPersonDetail = !identityUnconfirmed;
  const guardian = showsPersonDetail && currentWaiver ? guardianSignatureOf(currentWaiver) : null;
  const flaggedPrompts =
    showsPersonDetail &&
    (waiverStatus === "medical_review" || waiverStatus === "medical_not_cleared") &&
    currentWaiver?.medicalAnswers
      ? flaggedMedicalPrompts(currentWaiver.medicalAnswers)
      : [];
  // Age is shown only when the shop actually holds a date of birth — no
  // date, no line, rather than an "unknown" that reads as a gap to fill on
  // every diver who has never been asked (H-20260730-minimum-age-gate-data).
  const dateOfBirth = person.dateOfBirth;
  // With no date, the age the booker typed beside "Under 18" stands in, so the
  // crew reads "Minor · age 12" before the dock.
  const age = !showsPersonDetail
    ? null
    : dateOfBirth
      ? ageOnDate(dateOfBirth, tripDate)
      : (booking.declaredAge ?? null);
  // The booker's "Under 18" on this seat stands in for a date the shop does
  // not hold, for the badge and the co-signature alike.
  const minorDeclared = Boolean(booking.minorDeclaredAt);
  const minor =
    showsPersonDetail && (dateOfBirth ? isMinorOnDate(dateOfBirth, tripDate) : minorDeclared);
  const requiresGuardian = guardianSignatureRequired(dateOfBirth, signedToday, minorDeclared);
  const birthday = showsPersonDetail ? birthdayCallout(dateOfBirth, tripDate) : null;
  const hasEmergencyContact = Boolean(person.emergencyContactName && person.emergencyContactPhone);
  // An advisory, never a gate (`src/lib/boarding/findings.ts`): an instructor may plan around a deep site.
  // Withheld on a held seat, as everything measured against the matched person is.
  const depth = showsPersonDetail ? depthAdvisoryIn(seatRow?.advisories) : undefined;
  const notes = notesByBooking.get(booking.id) ?? [];
  // This row's blockers, each in its own sentence.
  const blockerTexts = rowBlockerTexts(readiness, {
    t,
    bookedAs: booking.identityBookedAs,
    fullName: person.fullName,
    reachable,
  });
  const depthText = depthWarningOrNull(t, depth);
  const depthShared = depthText !== null && sharedAdvisoryTexts.has(depthText);
  // A diver in a drysuit, theirs or ours, with no drysuit card on file
  // (H-20260916-rental-fit-describe-shop).
  const drysuitCard = showsPersonDetail
    ? checkDrysuitCard(
        rentalFitByBooking.get(booking.id)?.divesDry ?? false,
        readinessByBooking.get(booking.id)?.specialtyCertifications ?? [],
        person.drysuitExperienceSeenAt ?? null,
      )
    : ({ status: "ok" } as const);
  // The namesake refusal holds its row open: the way through is a control inside the row.
  const namesakeRefused = namesakeRefusedBookingId === booking.id;
  const arrivalControl = arrival?.controls.get(booking.id);
  // A finished departure's rebooking line, or the day before a cleared seat's paper pass.
  const arrivalBelow =
    arrival?.below.get(booking.id) ?? recordBelow?.get(booking.id) ?? readyBelow?.get(booking.id);
  // The charter seats sold only on this course seat, said in its Remove confirm and its move: those
  // seats stay booked, and still need the card to board.
  const carried = dependentCharters?.get(booking.id) ?? [];
  const carriedChartersNote =
    carried.length > 0
      ? t("trips.roster.courseSeatCarriesCharters", {
          name: person.fullName,
          trips: cachedListFormat(locale, { type: "conjunction" }).format(
            carried.map(
              (charter) =>
                `${charter.title} · ${formatDateTimeTz(charter.startsAt, locale, shopTimezone)}`,
            ),
          ),
        })
      : undefined;
  const holdOpen =
    keepOpenBookingId === booking.id ||
    namesakeRefused ||
    participantTypeCertBookingId === booking.id;
  return {
    ...entry,
    t,
    actions,
    arrival,
    WAIVER_CONTROLS,
    refundEligible,
    offersCreateOrder,
    shopSlug,
    shopTimezone,
    locale,
    tripId,
    requiresPayment,
    cancellationDeadline,
    mayWriteOffPayment,
    shopRentalItems,
    splitAsksDateOfBirth,
    certifyDefaultLevel,
    courseHasMaterials,
    readinessByBooking,
    rentalFitByBooking,
    courseNextStepByBooking,
    elearningQueryByBooking,
    elearningChecksOff,
    sameNameHeldSeats,
    sameNamePeople,
    heldSeatLastDiveDay,
    packageDivesByBooking,
    participantTypeCertBookingId,
    markRosterWaiverInPersonAction,
    markPaymentAction,
    previewPartyPaymentAction,
    markPartyPaidAction,
    removeBookingAction,
    setParticipantTypeAction,
    confirmIdentityAction,
    splitIdentityAction,
    repointIdentityAction,
    sendNewWaiverAction,
    addNoteAction,
    deleteNoteAction,
    saveEmergencyContactAction,
    certifyDiverAction,
    issuedCard: issuedCardByPerson?.get(person.id) ?? null,
    ...courseSeatActions(actions),
    updatePickupAction,
    updateDietaryNoteAction,
    // A booked seat, or one turned away before the start (`seatMoveForRow`).
    moveSeat: seatMoveForRow(booking, entry.checkedIn, moveSeat, partySeats.length),
    // Marked aboard a boat that has left: Remove says so and changes nothing (H-20261015-aboard-diver-removal-at).
    removeRefusedAboard: aboardAtSea?.get(booking.id) ?? null,
    carriedChartersNote,
    removeConfirm: removeConfirmFor(context, entry, seatRow, markFacts),
    materialsDone,
    courseProgress,
    elearningCode: elearningCodes
      ? { code: elearningCodes.byBooking.get(booking.id) ?? null, left: elearningCodes.left }
      : null,
    materialsPending,
    readiness,
    paymentStatus,
    paidOnlyExtras: seatRow?.paidOnlyExtras ?? false,
    paymentSource,
    paymentMark,
    partyPay,
    currentWaiver,
    waiverStatus,
    refusalRetired,
    /** An email or a text can reach the seat: its own word for "sent" or "nothing could be sent". */
    reachable,
    waiverControl,
    nitrox,
    identityUnconfirmed,
    showsPersonDetail,
    guardian,
    flaggedPrompts,
    age,
    minor,
    requiresGuardian,
    birthday,
    hasEmergencyContact,
    notes,
    blockerTexts,
    depthText,
    depthShared,
    drysuitCard,
    namesakeRefused,
    arrivalControl,
    arrivalBelow,
    holdOpen,
    settledRow,
    record,
  };
}

export type RosterSeat = ReturnType<typeof rosterSeat>;

function paymentSourceText(
  paymentSourceCode: ReturnType<typeof paymentSourceLine>,
  markFacts: PaymentMarkFacts | null,
  locale: string,
  t: RosterRowContext["t"],
) {
  const counterMark =
    paymentSourceCode === "counter" && markFacts?.mark
      ? {
          amount: formatMoneyCents(markFacts.mark.amountCents, markFacts.mark.currency, locale),
          method: markFacts.mark.method,
        }
      : null;
  return paymentSourceCode === "credit"
    ? t("trips.roster.paymentSourceCredit")
    : paymentSourceCode === "credit_returned"
      ? t("trips.roster.paymentSourceCreditReturned")
      : counterMark
        ? markFacts?.mark?.recordedByName
          ? t("trips.roster.paymentMarkLine", {
              ...counterMark,
              name: markFacts.mark.recordedByName,
            })
          : t("trips.roster.paymentMarkLineUnnamed", counterMark)
        : paymentSourceCode === "mixed"
          ? t("trips.roster.paymentSourceMixed")
          : paymentSourceCode === "online"
            ? markFacts?.balancePaid
              ? t("trips.roster.paymentSourceBalanceOnline")
              : t("trips.roster.paymentSourceOnline")
            : paymentSourceCode === "package"
              ? t("trips.roster.paymentSourcePackage")
              : paymentSourceCode === "counter"
                ? t("trips.roster.paymentSourceCounter")
                : paymentSourceCode === "waived"
                  ? t("trips.roster.paymentSourceWaived")
                  : null;
}

type RemovedSeatMoney = {
  name: string;
  paymentStatus: PaymentStatusValue | null | undefined;
  provider: string | null | undefined;
  paidByHandToo: boolean;
  turnedAway: boolean;
  facts: PaymentMarkFacts | null;
  hasWindow: boolean;
  insideWindow: boolean;
  mayRefund: boolean;
  locale: string;
};

export type RemoveConfirm = { text: string; choice: { refund: string; keep: string } | null };

/**
 * Remove's confirm, in money: the card refund it sends, the counter money it leaves on Orders, or,
 * past the window, the staffer's choice (H-20261224-late-removal-refund). A seat with nothing
 * captured asks only the question.
 */
export function removeConfirm(t: RosterRowContext["t"], seat: RemovedSeatMoney): RemoveConfirm {
  const { name, provider, facts } = seat;
  const say = (
    key: "unpaid" | "forfeit" | "late" | "owner" | "noWindow" | "refundCard" | "refundCounter",
  ) => ({
    text: t(`trips.roster.removeConfirm.${key}`, { name, amount }),
    choice: null,
  });
  const byCard = provider === "stripe" && !seat.paidByHandToo;
  const heldCents = byCard
    ? (facts?.onlineHeldCents ?? null)
    : (facts?.mark?.amountCents ?? facts?.handHeldCents ?? null);
  const currency = facts?.paymentCurrency ?? facts?.shopCurrency ?? "usd";
  const amount =
    heldCents && heldCents > 0
      ? formatMoneyCents(heldCents, currency, seat.locale)
      : t("trips.roster.removeConfirm.whatTheyPaid");
  if (!isCapturedPaymentStatus(seat.paymentStatus)) return say("unpaid");
  if (seat.turnedAway) return say("owner");
  if (seat.hasWindow && !seat.insideWindow) {
    if (provider === "dive_package" || provider === "trip_credit") return say("forfeit");
    if (!seat.mayRefund) return say("owner");
    return {
      ...say("late"),
      choice: {
        refund: t(`trips.roster.removeConfirm.${byCard ? "choiceCard" : "choiceCounter"}`, {
          amount,
        }),
        keep: t("trips.roster.removeConfirm.choiceKeep"),
      },
    };
  }
  if (!seat.hasWindow) return say("noWindow");
  return say(byCard ? "refundCard" : "refundCounter");
}

function removeConfirmFor(
  context: RosterRowContext,
  { person, booking }: RosterEntry,
  seatRow:
    | {
        paymentStatus?: PaymentStatusValue | null;
        paymentProvider?: string | null;
        paidByHandToo?: boolean;
      }
    | undefined,
  facts: PaymentMarkFacts | null,
): RemoveConfirm {
  return removeConfirm(context.t, {
    name: person.fullName,
    paymentStatus: seatRow?.paymentStatus,
    provider: seatRow?.paymentProvider,
    paidByHandToo: seatRow?.paidByHandToo ?? false,
    turnedAway: booking.turnedAwayAt !== null,
    facts,
    hasWindow: context.trip.cancellationDeadline !== null,
    insideWindow: context.refundEligible,
    mayRefund: context.trip.mayWriteOffPayment,
    locale: context.trip.locale,
  });
}
