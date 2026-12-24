import Link from "next/link";
import { waiverSendCopy } from "@/app/actions/waiver-send-types";
import { WaiverSendControl } from "@/app/shop/[shopSlug]/_components/today/WaiverSendControl";
import { AGENCY_KEYS } from "@/app/shop/[shopSlug]/divers/[personId]/_components/shared";
import { PaperWaiverControl } from "@/components/PaperWaiverControl";
import { paperWaiverCopy } from "@/components/paper-waiver-copy";
import { buttonClass } from "@/components/ui/button";
import { INSET_NOTE_CLASS } from "@/components/ui/card";
import { GroupLabel } from "@/components/ui/group-label";
import { StatusMarkColumn } from "@/components/ui/StatusMark";
import type { IssuedCard } from "@/features/certifications/agency-processing";
import { REFERRAL_PAPERS } from "@/features/training/referral-student";
import { READINESS_BLOCKERS } from "@/lib/boarding/readiness";
import { isDiver, isHeldToMedical } from "@/lib/bookings/participant-types";
import { paymentStanding } from "@/lib/money/payment-status";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatDateTimeTz, formatShortDate } from "@/lib/time/format";
import { COURSE_FORMS_BLOCK_BOARDING } from "@/lib/training/course-forms";
import { CourseFormsRowControl } from "./CourseFormsRowControl";
import { ElearningCheck } from "./ElearningCheck";
import { elearningCheckCopy } from "./elearning-check-copy";
import { PartyPaymentSection } from "./PartyPaymentSection";
import { PaymentStatusControl } from "./PaymentStatusControl";
import {
  PAYMENT_STATUSES_ALL,
  PAYMENT_STATUSES_RECORDING_ONLY,
  type RosterRows,
} from "./roster-model";
import type { RowIdentity } from "./roster-row-identity";
import type { RowReasonList } from "./roster-row-reason-list";
import type { RosterSeat } from "./roster-seat";
import { type ReferralControls, SeatCourseControls } from "./SeatCourseControls";
import { TrainingMarkControl } from "./TrainingMarkControl";

/** **Outstanding**: what the seat still needs, the first band of its panel. */
/**
 * What `rowOutstanding` reads, and from which builder: the seat's facts, the contact and package lines `rowIdentity` drew, and the desk-private lines `rowReasonList` set aside. A test builds this
 * without running the chain.
 */
export type RowOutstandingInput = Pick<
  RosterSeat,
  | "booking"
  | "person"
  | "t"
  | "arrival"
  | "WAIVER_CONTROLS"
  | "refundEligible"
  | "shopSlug"
  | "shopTimezone"
  | "locale"
  | "tripId"
  | "requiresPayment"
  | "cancellationDeadline"
  | "mayWriteOffPayment"
  | "certifyDefaultLevel"
  | "courseHasMaterials"
  | "readinessByBooking"
  | "courseNextStepByBooking"
  | "elearningQueryByBooking"
  | "elearningChecksOff"
  | "markRosterWaiverInPersonAction"
  | "markPaymentAction"
  | "previewPartyPaymentAction"
  | "markPartyPaidAction"
  | "partyPay"
  | "record"
  | "certifyDiverAction"
  | "saveCourseNextStepAction"
  | "markCardProcessedAction"
  | "issuedCard"
  | "setCourseMaterialsDoneAction"
  | "setCourseStepDoneAction"
  | "setElearningCodeAction"
  | "referralStudentAction"
  | "elearningCheckAction"
  | "recordPaperCourseFormAction"
  | "actions"
  | "materialsDone"
  | "courseProgress"
  | "elearningCode"
  | "paymentStatus"
  | "paidOnlyExtras"
  | "paymentSource"
  | "paymentMark"
  | "waiverStatus"
  | "waiverControl"
  | "refusalRetired"
  | "identityUnconfirmed"
  | "flaggedPrompts"
  | "requiresGuardian"
  | "blockerTexts"
  | "namesakeRefused"
> &
  Pick<RowIdentity, "identityContact" | "packageNote"> &
  Pick<RowReasonList, "deskPrivateLines"> &
  Pick<RosterRows, "trainingMarks"> & {
    partyLeadId?: string | null;
    /** A text can reach the seat (`RosterRows.textableBookings`). */
    textable: boolean;
  };

/** The agency a card goes to, by name; "the agency" where the course named none. */
function processingAgencyName(agency: IssuedCard["agency"], t: RosterSeat["t"]): string {
  return agency === "other" ? t("trips.roster.processedAgencyUnnamed") : t(AGENCY_KEYS[agency]);
}

/**
 * A referral student's line and its two papers, already worded (loop 5, row
 * 10); null for a seat nobody marked.
 */
function referralControls(
  booking: {
    referredInAt: Date | null;
    referralFormAt: Date | null;
    referralRecordAt: Date | null;
  },
  t: RosterSeat["t"],
  locale: string,
  timeZone: string,
): ReferralControls | null {
  if (!booking.referredInAt) return null;
  const doneLine = (at: Date | null) =>
    at
      ? t("trips.roster.referralCollectedLine", { date: formatShortDate(at, locale, timeZone) })
      : null;
  return {
    markedLine: t("trips.roster.referralLine", {
      date: formatShortDate(booking.referredInAt, locale, timeZone),
    }),
    papers: REFERRAL_PAPERS.map((paper) => ({
      paper,
      label:
        paper === "form"
          ? t("trips.roster.referralPaperForm")
          : t("trips.roster.referralPaperRecord"),
      doneLine: doneLine(paper === "form" ? booking.referralFormAt : booking.referralRecordAt),
    })),
  };
}

function paymentRemedyFor(seat: RowOutstandingInput, folio: boolean) {
  const {
    requiresPayment,
    booking,
    paymentStatus,
    paidOnlyExtras,
    markPaymentAction,
    mayWriteOffPayment,
    paymentSource,
    paymentMark,
    packageNote,
    refundEligible,
    cancellationDeadline,
    t,
    locale,
    shopTimezone,
    partyPay,
    previewPartyPaymentAction,
    markPartyPaidAction,
  } = seat;
  return requiresPayment ? (
    <div className="mt-3">
      <PaymentStatusControl
        bookingId={booking.id}
        summarizeStatus={!folio}
        status={paymentStanding(paymentStatus, paidOnlyExtras) ?? "unpaid"}
        action={markPaymentAction}
        allowedStatuses={
          mayWriteOffPayment ? PAYMENT_STATUSES_ALL : PAYMENT_STATUSES_RECORDING_ONLY
        }
        sourceNote={paidOnlyExtras ? null : paymentSource}
        mark={paymentMark}
        packageNote={packageNote}
        refundNote={
          refundEligible && cancellationDeadline
            ? t("trips.roster.refundEligibleUntil", {
                date: formatDateTimeTz(cancellationDeadline, locale, shopTimezone),
              })
            : null
        }
      />
      {partyPay ? (
        <PartyPaymentSection
          bookingId={booking.id}
          party={partyPay}
          previewAction={previewPartyPaymentAction}
          confirmAction={markPartyPaidAction}
          t={t}
        />
      ) : null}
    </div>
  ) : null;
}

/** This seat's training mark on a charter; none on a course session. */
function trainingMarkOf({ booking, trainingMarks }: RowOutstandingInput) {
  return trainingMarks?.bySeat.get(booking.id) ?? null;
}

function onSnorkelerMedicalHold({ booking, blockerTexts }: RowOutstandingInput): boolean {
  // Only a seat in the water on a medical hold: a rider is never held on one.
  return (
    booking.participantType === "snorkeler" &&
    blockerTexts.some(
      ({ blocker }) => blocker.code === "medical_review" || blocker.code === "medical_not_cleared",
    )
  );
}

function counterLeadFor(seat: RowOutstandingInput): string | null {
  const {
    booking,
    person,
    partyLeadId,
    record,
    waiverControl,
    blockerTexts,
    identityUnconfirmed,
    textable,
  } = seat;
  // A solo seat with no email and no text that can reach it can be sent nothing, so it signs on the
  // counter QR (ADR 20261105-waiver-folds-into-the-thread): its own one-seat queue. Kept once the
  // release waits on a physician, where the desk prints the form.
  const counterSeat =
    !partyLeadId &&
    !record &&
    (Boolean(waiverControl.action) ||
      blockerTexts.some(({ blocker }) => blocker.code === "medical_review")) &&
    !identityUnconfirmed &&
    !person.email &&
    !textable;
  return partyLeadId ?? (counterSeat ? booking.id : null);
}

function waiverRemedyFor(seat: RowOutstandingInput) {
  const {
    booking,
    person,
    t,
    shopSlug,
    tripId,
    partyLeadId,
    record,
    markRosterWaiverInPersonAction,
    waiverStatus,
    waiverControl,
    refusalRetired,
    requiresGuardian,
    namesakeRefused,
  } = seat;
  const counterLeadId = counterLeadFor(seat);
  const paperOverRefusal =
    waiverStatus === "medical_not_cleared" &&
    !refusalRetired &&
    isHeldToMedical(booking.participantType);
  return waiverControl.action || paperOverRefusal || (counterLeadId && !record) ? (
    <div className="mt-3">
      {counterLeadId && !record ? (
        <Link
          href={shopPath(shopSlug, "trips", tripId, "party", counterLeadId, "waivers")}
          className="me-3 inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline"
        >
          {partyLeadId ? t("trips.partyWaiverQueue.review") : t("trips.partyWaiverQueue.counter")}
        </Link>
      ) : null}
      {waiverControl.action ? (
        <WaiverSendControl
          surface="roster"
          tripId={tripId}
          bookingIds={[booking.id]}
          label={waiverControl.label}
          hint={waiverControl.hint}
          pendingLabel={
            waiverControl.action === "send" ? t("words.busy.sending") : t("trips.roster.resending")
          }
          confirmMessage={
            waiverControl.confirm
              ? t("trips.roster.confirmResendWaiver", { name: person.fullName })
              : undefined
          }
          className={buttonClass({ variant: waiverControl.variant, size: "sm" })}
          wrapperClassName=""
          copy={waiverSendCopy(t)}
        />
      ) : null}
      {waiverControl.action || paperOverRefusal ? (
        <PaperWaiverControl
          action={markRosterWaiverInPersonAction}
          bookingId={booking.id}
          copy={paperWaiverCopy(t, "roster")}
          requiresGuardian={requiresGuardian}
          // A diver is standing at this departure, so the staffer here can truthfully say they
          // watched both a namesake parent and child sign — the counter is the other such door,
          // the diver's record deliberately not one.
          offersNamesake
          // Drawn on this row's own refusal, or on a page notice that
          // named this booking, and on no other minor on the boat.
          noticedNamesake={namesakeRefused}
          // A page-level notice that landed the staffer back here reopens
          // the form; a refusal of this form no longer navigates at all.
          defaultOpen={namesakeRefused}
          // The fallback under the row's leading action reads in quiet
          // ink — a teal link out-shouted the bordered send pill above it
          variant="ghost"
        />
      ) : null}
    </div>
  ) : null;
}

function certificationRemedyFor({ person, t, shopSlug, blockerTexts }: RowOutstandingInput) {
  return blockerTexts.some(
    ({ blocker }) => READINESS_BLOCKERS[blocker.code].category === "certification",
  ) ? (
    <Link
      href={`/shop/${shopSlug}/divers/${person.id}#cards`}
      className="mt-2 -mb-3 inline-flex min-h-11 items-center align-bottom text-sm font-semibold text-primary hover:underline"
    >
      {t("trips.roster.reviewCertificationsLink")}
    </Link>
  ) : null;
}

function courseFormsRemedyFor(seat: RowOutstandingInput) {
  const {
    booking,
    person,
    t,
    tripId,
    readinessByBooking,
    recordPaperCourseFormAction,
    waiverControl,
    identityUnconfirmed,
    requiresGuardian,
  } = seat;
  return identityUnconfirmed ? null : (
    <CourseFormsRowControl
      tripId={tripId}
      bookingId={booking.id}
      personName={person.fullName}
      owed={readinessByBooking.get(booking.id)?.owedCourseForms ?? []}
      warnOnly={!COURSE_FORMS_BLOCK_BOARDING}
      offerSend={!waiverControl.action}
      requiresGuardian={requiresGuardian}
      recordAction={recordPaperCourseFormAction}
      t={t}
    />
  );
}

function referenceFactsFor(seat: RowOutstandingInput) {
  const { arrival, WAIVER_CONTROLS, waiverStatus, flaggedPrompts, identityContact } = seat;
  return (
    <>
      {arrival ? identityContact : null}
      {flaggedPrompts.length > 0 ? (
        <div className="mt-3 text-sm">
          <GroupLabel as="p">{WAIVER_CONTROLS[waiverStatus].label}</GroupLabel>
          <ul className="mt-1 flex list-disc flex-col gap-1 ps-4">
            {flaggedPrompts.map((prompt) => (
              <li key={prompt}>{prompt}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

function courseControlsFor(seat: RowOutstandingInput) {
  const {
    booking,
    person,
    t,
    shopTimezone,
    locale,
    certifyDefaultLevel,
    courseHasMaterials,
    courseNextStepByBooking,
    certifyDiverAction,
    saveCourseNextStepAction,
    markCardProcessedAction,
    issuedCard,
    setCourseMaterialsDoneAction,
    setCourseStepDoneAction,
    setElearningCodeAction,
    elearningCode,
    courseProgress,
    referralStudentAction,
    materialsDone,
  } = seat;
  return (
    <SeatCourseControls
      bookingId={booking.id}
      personId={person.id}
      t={t}
      certifyDiverAction={certifyDiverAction}
      certifyDefaultLevel={certifyDefaultLevel}
      saveCourseNextStepAction={saveCourseNextStepAction}
      nextStep={courseNextStepByBooking?.get(booking.id) ?? ""}
      markCardProcessedAction={markCardProcessedAction}
      processedCard={
        issuedCard
          ? {
              kind: issuedCard.kind,
              certificationId: issuedCard.certificationId,
              processing: issuedCard.processing,
              agency: processingAgencyName(issuedCard.agency, t),
              doneLine: issuedCard.processedAt
                ? t("trips.roster.processedLine", {
                    agency: processingAgencyName(issuedCard.agency, t),
                    date: formatShortDate(issuedCard.processedAt, locale, shopTimezone),
                  })
                : null,
            }
          : null
      }
      setCourseMaterialsDoneAction={setCourseMaterialsDoneAction}
      setCourseStepDoneAction={setCourseStepDoneAction}
      progress={courseProgress}
      setElearningCodeAction={setElearningCodeAction}
      elearningCode={elearningCode}
      materialsDoneLine={
        materialsDone
          ? materialsDone.byName
            ? t("trips.roster.materialsDoneLineBy", {
                date: formatShortDate(materialsDone.at, locale, shopTimezone),
                name: materialsDone.byName,
              })
            : t("trips.roster.materialsDoneLine", {
                date: formatShortDate(materialsDone.at, locale, shopTimezone),
              })
          : null
      }
      certifyMaterialsNote={
        courseHasMaterials && !materialsDone ? t("trips.roster.certifyMaterialsNote") : null
      }
      referralStudentAction={referralStudentAction}
      referral={referralControls(booking, t, locale, shopTimezone)}
    />
  );
}

function seatHasWork(seat: RowOutstandingInput): boolean {
  const { booking, arrival, record, identityContact, deskPrivateLines, flaggedPrompts } = seat;
  // Whether the panel's first band has anything in it — every condition
  // `outstanding` draws on, so an empty band never leaves its rule behind.
  return (
    Boolean(counterLeadFor(seat) && !record) ||
    Boolean(arrival && identityContact) ||
    deskPrivateLines.length > 0 ||
    Boolean(arrival && booking.reEntryAsk) ||
    flaggedPrompts.length > 0 ||
    onSnorkelerMedicalHold(seat) ||
    Boolean(seat.certifyDiverAction) ||
    Boolean(seat.saveCourseNextStepAction) ||
    Boolean(seat.setCourseMaterialsDoneAction) ||
    Boolean(seat.setCourseStepDoneAction) ||
    Boolean(seat.setElearningCodeAction) ||
    trainingMarkOf(seat) !== null ||
    seat.requiresPayment
  );
}

export function rowOutstanding(
  seat: RowOutstandingInput,
  { folio = false }: { folio?: boolean } = {},
) {
  const {
    booking,
    t,
    arrival,
    shopTimezone,
    locale,
    readinessByBooking,
    elearningQueryByBooking,
    elearningChecksOff,
    elearningCheckAction,
    actions,
    materialsDone,
    identityUnconfirmed,
    blockerTexts,
    deskPrivateLines,
  } = seat;
  const trainingMark = trainingMarkOf(seat);
  const snorkelerMedicalHold = onSnorkelerMedicalHold(seat);
  const paymentRemedy = paymentRemedyFor(seat, folio);
  const referenceFacts = referenceFactsFor(seat);
  const outstanding = (
    <>
      {!folio ? referenceFacts : null}
      {!folio && deskPrivateLines.length > 0 ? (
        <ul className="mt-2 grid gap-1 text-sm">
          {deskPrivateLines.map(({ key, text }) => (
            <li key={key} className="flex items-baseline gap-2 text-warning-strong">
              <StatusMarkColumn variant="warning" />
              <span>{text}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {!folio && arrival && booking.reEntryAsk ? (
        <p className={`mt-3 ${INSET_NOTE_CLASS}`}>{t(`shared.reEntry.${booking.reEntryAsk}`)}</p>
      ) : null}
      {blockerTexts.length > 0 ? (
        <>
          {/* A snorkeler is held on the dive medical exactly as a diver is (H-20261009-rider-snorkeler-medical).
              The way aboard without it is a rider's seat, whose chip carries the
              warning; this only points at that switch, it clears nothing. */}
          {snorkelerMedicalHold ? (
            <p className="mt-2 text-sm text-muted">
              {t("participants.roster.snorkelerMedicalHint")}
            </p>
          ) : null}
        </>
      ) : null}

      {isDiver(booking.participantType) ? courseControlsFor(seat) : null}
      {/* The materials tick, read off PADI's own eLearning page when the
          DiveDay browser extension is here (H-20261008-padi-elearning-check). */}
      {elearningCheckAction && isDiver(booking.participantType) ? (
        <ElearningCheck
          query={elearningQueryByBooking?.get(booking.id) ?? null}
          bookingId={booking.id}
          materialsDone={Boolean(materialsDone)}
          action={elearningCheckAction}
          copy={elearningCheckCopy(t)}
          offNote={elearningChecksOff ? t("shared.padiChecksOff") : null}
        />
      ) : null}

      {trainingMark ? (
        <TrainingMarkControl
          bookingId={booking.id}
          training={trainingMark}
          markAction={actions.markTrainingDiveAction}
          clearAction={actions.clearTrainingDiveAction}
          locale={locale}
          timezone={shopTimezone}
          t={t}
        />
      ) : null}

      {/* The course's own forms, which the release's control above does not
          speak for (ADR 20261008-course-forms). Withheld on a held seat, like
          every other write onto the diver's record from this row. */}

      {!folio ? paymentRemedy : null}
    </>
  );

  /** **Reference**: what is merely true about this seat, one tap away. */
  return {
    outstanding,
    referenceFacts,
    paymentRemedy,
    hasWork: seatHasWork(seat),
    waiverRemedy: waiverRemedyFor(seat),
    certificationRemedy: certificationRemedyFor(seat),
    courseFormsRemedy: courseFormsRemedyFor(seat),
    hasCourseForms:
      !identityUnconfirmed &&
      (readinessByBooking.get(booking.id)?.owedCourseForms?.length ?? 0) > 0,
  };
}

export type RowOutstanding = ReturnType<typeof rowOutstanding>;
