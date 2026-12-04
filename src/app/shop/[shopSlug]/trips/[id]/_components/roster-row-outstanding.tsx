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
import { STAFF_RE_ENTRY_KEYS } from "@/features/trips/dive-intent";
import { BLOCKER_CATEGORY } from "@/lib/boarding/readiness";
import { isDiver } from "@/lib/bookings/participant-types";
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
  | "paymentStatusCopy"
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
  | "paymentSource"
  | "paymentMark"
  | "waiverStatus"
  | "waiverControl"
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
    paymentStatusCopy,
    partyPay,
    previewPartyPaymentAction,
    markPartyPaidAction,
  } = seat;
  return requiresPayment ? (
    <div className="mt-3">
      <PaymentStatusControl
        bookingId={booking.id}
        summarizeStatus={!folio}
        status={paymentStatus ?? "unpaid"}
        action={markPaymentAction}
        allowedStatuses={
          mayWriteOffPayment ? PAYMENT_STATUSES_ALL : PAYMENT_STATUSES_RECORDING_ONLY
        }
        sourceNote={paymentSource}
        mark={paymentMark}
        packageNote={packageNote}
        refundNote={
          refundEligible && cancellationDeadline
            ? t("trips.roster.refundEligibleUntil", {
                date: formatDateTimeTz(cancellationDeadline, locale, shopTimezone),
              })
            : null
        }
        copy={paymentStatusCopy}
      />
      {partyPay ? (
        <PartyPaymentSection
          bookingId={booking.id}
          party={partyPay}
          previewAction={previewPartyPaymentAction}
          confirmAction={markPartyPaidAction}
          copy={paymentStatusCopy}
          t={t}
        />
      ) : null}
    </div>
  ) : null;
}

export function rowOutstanding(
  seat: RowOutstandingInput,
  { folio = false }: { folio?: boolean } = {},
) {
  const {
    booking,
    person,
    t,
    arrival,
    WAIVER_CONTROLS,
    shopSlug,
    shopTimezone,
    locale,
    tripId,
    requiresPayment,
    certifyDefaultLevel,
    courseHasMaterials,
    readinessByBooking,
    courseNextStepByBooking,
    elearningQueryByBooking,
    elearningChecksOff,
    markRosterWaiverInPersonAction,
    partyLeadId,
    record,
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
    elearningCheckAction,
    recordPaperCourseFormAction,
    actions,
    trainingMarks,
    materialsDone,
    waiverStatus,
    waiverControl,
    identityUnconfirmed,
    flaggedPrompts,
    requiresGuardian,
    blockerTexts,
    namesakeRefused,
    identityContact,
    deskPrivateLines,
    textable,
  } = seat;
  // This seat's training mark on a charter (issue #2275); none on a course session.
  const trainingMark = trainingMarks?.bySeat.get(booking.id) ?? null;
  // Only a seat in the water on a medical hold: a rider is never held on one.
  const snorkelerMedicalHold =
    booking.participantType === "snorkeler" &&
    blockerTexts.some(
      ({ blocker }) => blocker.code === "medical_review" || blocker.code === "medical_not_cleared",
    );
  // A solo seat with no email and no text that can reach it can be sent
  // nothing, so it signs on the counter QR (issues #3984 and #4039, ADR
  // 20261105-waiver-folds-into-the-thread): its own one-seat queue. Kept once
  // the release waits on a physician, where the desk prints the form.
  const counterSeat =
    !partyLeadId &&
    !record &&
    (Boolean(waiverControl.action) ||
      blockerTexts.some(({ blocker }) => blocker.code === "medical_review")) &&
    !identityUnconfirmed &&
    !person.email &&
    !textable;
  const counterLeadId = partyLeadId ?? (counterSeat ? booking.id : null);
  const waiverRemedy =
    waiverControl.action || (counterLeadId && !record) ? (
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
          <>
            <WaiverSendControl
              surface="roster"
              tripId={tripId}
              bookingIds={[booking.id]}
              label={waiverControl.label}
              hint={waiverControl.hint}
              pendingLabel={
                waiverControl.action === "send"
                  ? t("words.busy.sending")
                  : t("trips.roster.resending")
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
            {/* A diver who signed on paper or on shore: let a non-diver
              record it so the waiver gate isn't held up by a signature the
              app never sees. */}
            <PaperWaiverControl
              action={markRosterWaiverInPersonAction}
              bookingId={booking.id}
              copy={paperWaiverCopy(t, "roster")}
              requiresGuardian={requiresGuardian}
              // A diver is standing at this departure, so the staffer here can
              // truthfully say they watched both a namesake parent and child
              // sign — the counter is the other such door, the diver's record
              // deliberately not one.
              offersNamesake
              // Drawn on this row's own refusal, or on a page notice that
              // named this booking, and on no other minor on the boat.
              noticedNamesake={namesakeRefused}
              // A page-level notice that landed the staffer back here reopens
              // the form; a refusal of this form no longer navigates at all.
              defaultOpen={namesakeRefused}
              // The fallback under the row's leading action reads in quiet
              // ink — a teal link out-shouted the bordered send pill above it
              // (design review 2026-08-29).
              variant="ghost"
            />
          </>
        ) : null}
      </div>
    ) : null;
  const certificationRemedy = blockerTexts.some(
    ({ blocker }) => BLOCKER_CATEGORY[blocker.code] === "certification",
  ) ? (
    <Link
      href={`/shop/${shopSlug}/divers/${person.id}#cards`}
      className="mt-2 -mb-3 inline-flex min-h-11 items-center align-bottom text-sm font-semibold text-primary hover:underline"
    >
      {t("trips.roster.reviewCertificationsLink")}
    </Link>
  ) : null;
  const courseFormsRemedy = identityUnconfirmed ? null : (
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
  const paymentRemedy = paymentRemedyFor(seat, folio);
  const referenceFacts = (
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
        <p className={`mt-3 ${INSET_NOTE_CLASS}`}>{t(STAFF_RE_ENTRY_KEYS[booking.reEntryAsk])}</p>
      ) : null}
      {blockerTexts.length > 0 ? (
        <>
          {/* Every named problem carries its handle. The waiver, payment,
              and identity blockers already do — their controls are on this
              row — but a certification-family blocker's fix lives on the
              diver's record (design review 2026-08-21).

              Its 44px box carries 12px nobody sees under the words, and the
              next line's `mt-3` stacked on it: 45px of air between two text
              lines (K-551). `-mb-3 align-bottom` gives that half back, as
              `buttonClass`'s `outdent` does for a quiet button, so the next
              line's box meets this one's and the target stays whole. */}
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

      {/* A course's student is its diver: a snorkeler or a rider on the
          session is not certified, nudged or ticked off (issue #2226). */}
      {isDiver(booking.participantType) ? (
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
      ) : null}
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

      {/* The waiver, when there is one to send. The control's own face is
          the status and its label is the next action; a signed waiver has
          no control at all — its date line is reference, in the panel. */}

      {/* A training dive on a charter (issue #2275): the mark, or the course
          seats it may name. Before the forms it brings with it. */}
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

      {/* Whenever this departure takes money — never relocated by what the
          status happens to be, so the control a staffer just used to mark a
          seat Paid cannot vanish into a collapsed panel at the instant it
          lands. */}
      {!folio ? paymentRemedy : null}
    </>
  );

  // Whether the panel's first band has anything in it — every condition
  // `outstanding` draws on, so an empty band never leaves its rule behind.
  const hasWork =
    Boolean(counterLeadId && !record) ||
    Boolean(arrival && identityContact) ||
    deskPrivateLines.length > 0 ||
    Boolean(arrival && booking.reEntryAsk) ||
    flaggedPrompts.length > 0 ||
    snorkelerMedicalHold ||
    Boolean(certifyDiverAction) ||
    Boolean(saveCourseNextStepAction) ||
    Boolean(setCourseMaterialsDoneAction) ||
    Boolean(setCourseStepDoneAction) ||
    Boolean(setElearningCodeAction) ||
    trainingMark !== null ||
    requiresPayment;

  /**
   * **Reference**: what is merely true about this seat, one tap away.
   */
  return {
    outstanding,
    referenceFacts,
    paymentRemedy,
    hasWork,
    waiverRemedy,
    certificationRemedy,
    courseFormsRemedy,
    hasCourseForms:
      !identityUnconfirmed &&
      (readinessByBooking.get(booking.id)?.owedCourseForms?.length ?? 0) > 0,
  };
}

export type RowOutstanding = ReturnType<typeof rowOutstanding>;
