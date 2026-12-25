import Link from "next/link";
import { type ReactNode, Suspense } from "react";
import { ActivityLog } from "@/components/ActivityLog";
import { AutoOpenDetails } from "@/components/AutoOpenDetails";
import { ScrollToHash } from "@/components/ScrollToHash";
import { SubmitButton } from "@/components/SubmitButton";
import { UndoToast } from "@/components/UndoToast";
import { buttonClass } from "@/components/ui/button";
import { sectionCardClass, TONE_PANEL_CLASS } from "@/components/ui/card";
import { DisclosureRowList, SummaryCaret } from "@/components/ui/disclosure";
import { controlClass, Field, FieldGrid, FormStatus } from "@/components/ui/form";
import { groupLabelClass } from "@/components/ui/group-label";
import { Select } from "@/components/ui/Select";
import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { TripGuests } from "@/features/trips/trip-guests";
import { activityLine } from "@/i18n/activity-labels";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { type StaffTranslator, staffTranslator } from "@/i18n/staff-messages";
import { cancellationDeadline } from "@/lib/money/deposits";
import { currencySymbol, toShopCurrency } from "@/lib/money/money";
import type { MarkRetry } from "@/lib/money/payment-marks";
import type { BookableDiver } from "@/lib/people/diver-choice-types";
import { type FormNotice, noticeForForm, shopPath } from "@/lib/platform/staff-notices";
import { formatShortDate } from "@/lib/time/format";
import { toDateInputValue, utcToWallTime } from "@/lib/time/zoned";
import { isFull, seatsOnSale, spotsRemaining } from "@/lib/trips/trips";
import type { PaperWaiverAction } from "@/lib/waivers/paper-waiver-form";
import { recordPaperCourseFormAction } from "../course-actions";
import type { PasteListState } from "../paste-list-actions";
import { AddDiverSection, type SeatRequestContext } from "./AddDiverSection";
import { ADD_A_BOOKING_ID } from "./add-a-booking-id";
import { bulkOfferBatch, fillingBulkOffer } from "./bulk-offer";
import { carryTargetLabel } from "./carry-target-label";
import { elearningCodesOffered } from "./course-roster-actions";
import { DealLeadTime } from "./DealLeadTime";
import { DepartureNoteSection } from "./DepartureNoteSection";
import { FillSeatsCard } from "./FillSeatsCard";
import type { FixListPhase, TripFix } from "./guest-fix-rows";
import { InviteSuggestionsGroup } from "./InviteSuggestionsGroup";
import { LastMinuteDealSection } from "./LastMinuteDealSection";
import { MixedTrainingForTrip } from "./MixedTrainingAdvisory";
import { moveSeatRefusalFor } from "./move-seat-refusal";
import { OpenAddBand } from "./OpenAddBand";
import { PasteListSection } from "./PasteListSection";
import { PAYMENT_METHOD_WORDS, PAYMENT_STATUS_WORDS } from "./payment-words";
import { type RosterArrival, RosterSection } from "./RosterSection";
import type {
  PartyPreview,
  RosterActions,
  RosterRecord,
  RosterRows,
  RosterTrip,
  SeatMove,
} from "./roster-model";
import { TrainingPlanWithDepth } from "./TrainingPlanWithDepth";
import { FOOT_ROW_BODY, FOOT_ROW_SUMMARY } from "./TripAboutSection";
import { TripNoticeBanner } from "./TripNoticeBanner";
import { whoWantsInGroupsOf } from "./who-wants-in-rows";

const ROSTER_WORDS = [
  "shared.waiverSend",
  "shared.sendHold.undo",
  "words.busy.sending",
  "words.did.copied",
  "trips.partyWaiverQueue.counter",
  "trips.roster.moveSeat",
  "trips.roster.moveSeatTo",
  "trips.roster.moveSeatNote",
  "trips.roster.moveSeatChoose",
  "trips.roster.moveSeatPending",
  "trips.roster.moveSeatSubmit",
  "words.dismiss.neverMind",
  "trips.roster.paymentPrefix",
  "trips.roster.paymentStatusLabel",
  ...Object.values(PAYMENT_STATUS_WORDS),
  ...Object.values(PAYMENT_METHOD_WORDS),
  "trips.roster.paymentUpdate",
  "trips.roster.paymentUpdating",
  "trips.roster.paymentAmountLabel",
  "trips.roster.paymentRefundAmountLabel",
  "trips.roster.paymentRefundHint",
  "trips.roster.paymentMethodLabel",
  "trips.roster.paymentOverPrice",
  "trips.roster.processWith",
  "trips.roster.processOpening",
  "trips.roster.processOpened.padi",
  "trips.roster.processOpened.ssi",
  "trips.roster.processSignedOut.padi",
  "trips.roster.processSignedOut.ssi",
  "trips.roster.processFailed",
  "trips.roster.agencyCheckAll",
  "divers.certifications.agencyCheck",
  "divers.certifications.checkWithAgency",
  "divers.certifications.searchAgencyPortal",
  "divers.certifications.checkWithAgencyMemberSignIn",
  "divers.shared.agencies",
  "divers.notices.invalid",
  "divers.notices.cardUndoFailed",
  "shared.certificationSummary.nitrox",
  "shared.readiness.specialties",
  "shared.undoToast",
  "shared.limits.sendLimit",
  "words.busy.undoing",
  "words.busy.adding",
  "words.busy.saving",
  "words.busy.restoring",
  "today.helpRequest",
  "today.paymentAction",
  "shared.forgiving",
  "shared.paperWaiver",
  "shared.guardian.relationshipOption",
  "words.busy.recording",
  "trips.notices.waiverMedicalAttestation",
  "trips.notices.waiverGuardianName",
  "trips.notices.waiverIdentityUnconfirmed",
  "trips.notices.waiverError",
  "trips.fixList.close",
  "trips.roster.courseForms.showQr",
  "trips.roster.courseForms.showQrFor",
  "trips.roster.courseForms.qrTitle",
  "trips.roster.courseForms.qrScan",
  "trips.roster.courseForms.qrClose",
  "trips.roster.courseForms.qrLoading",
  "trips.roster.courseForms.qrFailed",
  "trips.roster.elearningCheck",
  "shared.undoToast.undo",
  "shared.undoToast.dismiss",
  "words.busy.undoing",
] as const;

const OFFER_WORDS = [
  "trips.whoWantsIn.offerSeat",
  "trips.whoWantsIn.sent",
  "trips.whoWantsIn.couldntSend",
  "trips.whoWantsIn.writeTo",
  "trips.whoWantsIn.copyFor",
  "trips.whoWantsIn.copyFailed",
  "trips.whoWantsIn.emailSubject",
  "trips.whoWantsIn.emailBody",
  "trips.whoWantsIn.addDiscount",
  "trips.whoWantsIn.discountHint",
  "trips.lastMinute.discountPercentAriaLabel",
  "trips.lastMinute.discountKindAriaLabel",
  "trips.clock.filling.offerResult",
  "trips.clock.filling.offerAlreadyEmailed",
  "words.did.copied",
  "words.busy.sending",
  "shared.sendHold.undo",
] as const;

type FormAction = (formData: FormData) => void | Promise<void>;
type PasteListAction = (
  state: PasteListState | undefined,
  formData: FormData,
) => Promise<PasteListState>;

type TripRosterActions = {
  addBookingAction: FormAction;
  addExistingDiverAction: FormAction;
  /** "Paste a list": a reducer, answered in the form (no list travels in a URL). */
  pasteListAction: PasteListAction;
  addToWaitlistAction: FormAction;
  addKnownToWaitlistAction: FormAction;
  createDirectTripInvitationAction: FormAction;
  invitePastDiverAction: FormAction;
  /** A reducer, not a plain `FormAction`: a refused paper release answers in
   * the form with the typed values rather than redirecting. */
  markRosterWaiverInPersonAction: PaperWaiverAction;
  markPaymentAction: FormAction;
  previewPartyPaymentAction: FormAction;
  markPartyPaidAction: FormAction;
  removeBookingAction: FormAction;
  moveSeat?: SeatMove;
  /** The demand banner's "Carry the wait list". */
  carryWaitlistAction?: FormAction;
  setParticipantTypeAction: FormAction;
  confirmDiverIdentityAction: FormAction;
  splitDiverIdentityAction: FormAction;
  repointDiverIdentityAction: FormAction;
  /** Drawn only for an owner or manager (`can(…, "retireMedicalRefusal")`). */
  sendNewWaiverAction?: FormAction;
  certifyDiverAction?: FormAction;
  saveCourseNextStepAction?: FormAction;
  markCardProcessedAction?: FormAction;
  setCourseMaterialsDoneAction?: FormAction;
  setCourseStepDoneAction?: FormAction;
  setElearningCodeAction?: FormAction;
  referralStudentAction?: FormAction;
  elearningCheckAction?: RosterActions["elearningCheckAction"];
  agencyCheckAction?: RosterActions["agencyCheckAction"];
  agencyListedAction?: RosterActions["agencyListedAction"];
  addInternalNoteAction: FormAction;
  deleteInternalNoteAction: FormAction;
  saveRosterEmergencyContactAction: FormAction;
  updateBookingPickupAction: (formData: FormData) => void | Promise<void>;
  updateBookingDietaryNoteAction: (formData: FormData) => void | Promise<void>;
  undoRemoveBookingAction: FormAction;
  restoreInternalNoteAction: FormAction;
  /** Absent on a course session, and for a staffer who may not configure trips. */
  markTrainingDiveAction?: FormAction;
  clearTrainingDiveAction?: FormAction;
};

/** Everything `TripRosterContent` draws, assembled once by its caller and handed over as one object. */
export type TripRosterContentContext = {
  guests: TripGuests;
  /** A guide in the water is rostered (`overview.crew.inWaterCrew`): the decompression reminder covers them too. */
  inWaterCrew?: { instructorCount: number; assistantCount: number };
  shopSlug: string;
  shopName: string;
  locale: string;
  timezone: string;
  /** The shop's rental catalog, read by the ledger's fit line (`RosterSection`). */
  shopRentalItems?: readonly string[];
  /** The shop offers hotel pickups (the Features page): only then may a seat set one. */
  offersHotelPickup: boolean;
  tripNotice?: FormNotice;
  pageNotice?: FormNotice & { moveRefusalOrigin?: string };
  /** The deleted booking note's id, for its Undo (never its text). */
  noteDeleted?: { noteId: string };
  confirmName?: string;
  confirmEmail?: string;
  confirmPhone?: string;
  undoBookingId?: string;
  keepOpenBookingId?: string;
  /** A refused Paid mark, to reopen the sheet holding what was typed. */
  paymentMarkRetry?: { bookingId: string } & MarkRetry;
  /** A party payment waiting on its confirm. */
  partyPreview?: PartyPreview;
  /** The seat whose paper release was refused for a namesake co-signer. */
  namesakeRefusedBookingId?: string;
  /** The seat whose change into diving the card check just refused. */
  participantTypeCertBookingId?: string;
  mayWriteOffPayment: boolean;
  /** Whether this staffer may raise an invoice — see `RosterSection`. */
  canManageOrders: boolean;
  /**
   * What reads as the roster's consequence rather than its footnote — on the
   * departure page, the packing list derived from these very seats.
   */
  afterRoster?: ReactNode;
  /** The desk's taps and groups, once arrivals open — see `RosterSection`. */
  arrival?: RosterArrival;
  /** The departure is finished: the ledger is its record (`RosterRecord`). */
  record?: RosterRecord;
  /** What the URL asked of the add band. */
  addBand?: {
    open: boolean;
    requestGone?: ReactNode;
    request?: {
      context: SeatRequestContext;
      card: ReactNode;
      search?: { query: string; candidates: BookableDiver[] };
    };
    /** A rebook link's diver (`?person=`), picked by id and kept as the search text. */
    person?: { query: string; candidates: BookableDiver[] };
  };
  /**
   * `acceptsNewDivers`, read by the page against its clock: false on a departure that has sailed,
   * is held or is cancelled, and then no add or invite control is drawn at all.
   */
  acceptsDivers: boolean;
  /** Where "Add a guest" goes (`?add=1#add-a-booking` on the shown phase). */
  addGuestHref?: string;
  /** The live roles may send a wait-list invite (`seat_wanted`'s audience), as the action will. */
  mayInviteFromWaitlist: boolean;
  /** The role may discount (`canPerson(…, "managePaymentSettings")`): "with a discount" on the Offer. */
  mayDiscount: boolean;
  /** The shop's currency, for a fixed-amount discount. */
  currency: string | null;
  actions: TripRosterActions;
  /** The phase the list is drawn for (ADR 20261117-trip-page-clock); Filling also draws its Fill card. */
  phase: FixListPhase;
  /** What holds the whole boat up, leading the fix list. */
  tripFixes?: readonly TripFix[];
  /** Quiet lines under the ready guests the day before. */
  afterReady?: ReactNode;
  /**
   * The shop sells this departure somewhere else (`soldElsewhere`): Filling draws no demand banner,
   * past guests or booking link (who asked for this departure stays).
   */
  soldElsewhere?: boolean;
};

function ledgerTrip(context: TripRosterContentContext): RosterTrip {
  const { guests, shopSlug, timezone, locale, inWaterCrew } = context;
  const { trip, requirement, tripDateIso, paymentsConnected } = guests;
  return {
    shopSlug,
    rehearsal: trip.isRehearsal,
    exceedsNoDecoLimits: trip.exceedsNoDecoLimits,
    divingCrew: Boolean(
      inWaterCrew && inWaterCrew.instructorCount + inWaterCrew.assistantCount > 0,
    ),
    shopTimezone: timezone,
    locale,
    tripId: trip.id,
    booked: trip.booked,
    capacity: trip.sellableCapacity,
    tripDate: tripDateIso,
    requiresPayment: Boolean(requirement?.requiresPayment),
    paymentsConnected,
    cancellationDeadline: cancellationDeadline(trip),
    mayWriteOffPayment: context.mayWriteOffPayment,
    canManageOrders: context.canManageOrders,
    shopRentalItems: context.shopRentalItems,
    splitAsksDateOfBirth: guests.splitAsksDateOfBirth,
    certifyDefaultLevel: guests.certifyDefaultLevel,
    courseHasMaterials: guests.courseHasMaterials,
    courseSteps: guests.courseSteps,
    elearningCodes: guests.elearningCodes,
    courseMaterialsOpen: guests.courseMaterialsOpen,
  };
}

function ledgerRows(context: TripRosterContentContext): RosterRows {
  const { guests } = context;
  const { roster, notesByBooking, courseNextStepByBooking, byBooking } = guests;
  return {
    roster,
    readinessByBooking: byBooking.readiness,
    waiverByBooking: byBooking.waiver,
    textableBookings: guests.textableBookings,
    ...guests.fixListFacts,
    rentalFitByBooking: byBooking.rentalFit,
    nitroxByBooking: byBooking.nitrox,
    notesByBooking,
    courseNextStepByBooking,
    elearningQueryByBooking: guests.elearningQueryByBooking,
    elearningChecksOff: guests.elearningChecksOff,
    agencyCheckCardsByPerson: guests.agencyCheckCardsByPerson,
    issuedCardByPerson: guests.issuedCardByPerson,
    courseMaterialsDoneByPerson: guests.courseMaterialsDoneByPerson,
    courseProgressByPerson: guests.courseProgressByPerson,
    sameNameHeldSeats: guests.sameNameHeldSeats,
    aboardAtSea: guests.aboardAtSea,
    sameNamePeople: guests.sameNamePeople,
    dependentCharters: guests.dependentCharters,
    trainingMarks: guests.trainingMarks,
    heldSeatLastDiveDay: guests.heldSeatLastDiveDay,
    packageDivesByBooking: guests.packageDivesByBooking,
    paymentMarksByBooking: guests.paymentMarksByBooking,
    keepOpenBookingId: context.keepOpenBookingId,
    paymentMarkRetry: context.paymentMarkRetry,
    partyPreview: context.partyPreview,
    namesakeRefusedBookingId: context.namesakeRefusedBookingId,
    participantTypeCertBookingId: context.participantTypeCertBookingId,
  };
}

function ledgerActions(
  context: TripRosterContentContext,
  moveSeat: SeatMove | undefined,
): RosterActions {
  const { guests, actions, record, offersHotelPickup } = context;
  const { trip } = guests;
  return {
    markRosterWaiverInPersonAction: actions.markRosterWaiverInPersonAction,
    markPaymentAction: actions.markPaymentAction,
    previewPartyPaymentAction: actions.previewPartyPaymentAction,
    markPartyPaidAction: actions.markPartyPaidAction,
    removeBookingAction: actions.removeBookingAction,
    moveSeat,
    setParticipantTypeAction: actions.setParticipantTypeAction,
    confirmIdentityAction: actions.confirmDiverIdentityAction,
    splitIdentityAction: actions.splitDiverIdentityAction,
    repointIdentityAction: actions.repointDiverIdentityAction,
    sendNewWaiverAction: actions.sendNewWaiverAction,
    addNoteAction: actions.addInternalNoteAction,
    deleteNoteAction: actions.deleteInternalNoteAction,
    saveEmergencyContactAction: actions.saveRosterEmergencyContactAction,
    certifyDiverAction: guests.certifies ? actions.certifyDiverAction : undefined,
    saveCourseNextStepAction: actions.saveCourseNextStepAction,
    markCardProcessedAction: actions.markCardProcessedAction,
    setCourseMaterialsDoneAction: guests.courseHasMaterials
      ? actions.setCourseMaterialsDoneAction
      : undefined,
    setCourseStepDoneAction:
      guests.courseSteps.length > 0 ? actions.setCourseStepDoneAction : undefined,
    setElearningCodeAction: elearningCodesOffered(guests, actions),
    elearningCheckAction: guests.courseHasMaterials ? actions.elearningCheckAction : undefined,
    referralStudentAction: actions.referralStudentAction,
    // A finished departure is its record: nothing on it is checked.
    agencyCheckAction: record ? undefined : actions.agencyCheckAction,
    agencyListedAction: record ? undefined : actions.agencyListedAction,
    // A course form signed on paper (ADR 20261008-course-forms).
    recordPaperCourseFormAction: recordPaperCourseFormAction.bind(null, trip.id),
    // A training dive on a charter.
    markTrainingDiveAction: record ? undefined : actions.markTrainingDiveAction,
    clearTrainingDiveAction: record ? undefined : actions.clearTrainingDiveAction,
    updatePickupAction: offersHotelPickup ? actions.updateBookingPickupAction : undefined,
    // Only a departure that serves lunch aboard asks for a lunch note.
    updateDietaryNoteAction: trip.lunchAboard ? actions.updateBookingDietaryNoteAction : undefined,
  };
}

/** The Trip ledger body, which the departure's Trip page renders. */
export function TripRosterContent({ context }: { context: TripRosterContentContext }) {
  const {
    guests,
    shopSlug,
    locale,
    timezone,
    pageNotice,
    noteDeleted,
    undoBookingId,
    afterRoster = null,
    arrival,
    record,
    acceptsDivers,
    actions,
  } = context;
  const t = staffTranslator(locale);
  const { trip, roster, demand } = guests;

  const moveRefusal = moveSeatRefusalFor({
    origin: pageNotice?.moveRefusalOrigin,
    notice: pageNotice,
    roster,
    moveSeat: actions.moveSeat,
    record: Boolean(record),
    aboardAtSea: guests.aboardAtSea,
  });
  const moveSeat = actions.moveSeat ? { ...actions.moveSeat, refusal: moveRefusal } : undefined;
  const whoWantsInGroups = whoWantsInGroupsOf({ guests, t, locale, timezone });
  const addStatus = noticeForForm(context.tripNotice, "add-diver");
  const rosterSection = (
    <StaffIntlProvider locale={locale} timeZone={timezone} namespaces={ROSTER_WORDS}>
      <RosterSection
        trip={ledgerTrip(context)}
        rows={ledgerRows(context)}
        actions={ledgerActions(context, moveSeat)}
        slots={{
          arrival,
          record,
          phase: context.phase,
          tripFixes: context.tripFixes,
          afterReady: context.afterReady,
          // The list's own door to the add form, gone while that form is open.
          addGuestHref: acceptsDivers && !context.addBand?.open ? context.addGuestHref : null,
        }}
      />
    </StaffIntlProvider>
  );

  // Filling answers in the desk's order: who is on the trip, then how to fill it.
  const guestsLead = roster.length > 0 || (context.tripFixes?.length ?? 0) > 0;
  const fillCard =
    context.phase === "filling" && !guests.cancelled ? (
      <FillingCard context={context} whoWantsInGroups={whoWantsInGroups} />
    ) : null;
  return (
    // `contents`, so these blocks lie in the page's flow; `space-y-10` is the page's stack carried
    // through it, since the page's own reaches only its direct children, and this box is one.
    <div data-trip-guests-ready className="contents space-y-10">
      {noteDeleted ? (
        <UndoToast
          message={t("trips.roster.noteDeletedToast")}
          action={actions.restoreInternalNoteAction}
          fields={noteDeleted}
          pendingLabel={t("words.busy.undoing")}
          undoLabel={t("shared.undoToast.undo")}
          dismissLabel={t("shared.undoToast.dismiss")}
        />
      ) : (
        <TripNoticeBanner
          notice={moveRefusal ? undefined : pageNotice}
          locale={locale}
          undoBookingId={undoBookingId}
          undoAction={actions.undoRemoveBookingAction}
        />
      )}
      <FormStatus tone={addStatus?.tone}>{addStatus?.text}</FormStatus>

      {demand && context.phase === "filling" && !context.soldElsewhere ? (
        // A card in a tone (`TONE_PANEL_CLASS`), not a 12px inset box: its
        // corners were tighter than every card's, its words 4px further in.
        <section className={`${TONE_PANEL_CLASS} border-warning/40 bg-warning-tint`}>
          <p className={groupLabelClass("warning")}>{t("trips.guests.demandSignal")}</p>
          <h2 className={`mt-1 text-balance ${SECTION_TITLE_CLASS}`}>
            {t("trips.guests.demandHeading")}
          </h2>
          <p className="mt-1 text-sm text-muted">
            {t("trips.guests.demandBody", { count: demand.unmetSeats })}
          </p>
          <Link
            // `carryFrom` makes the add itself carry this departure's wait list; the course rides
            // along because a wait list only carries to a departure of the same course.
            href={`${shopPath(shopSlug, "schedule", "board")}?${new URLSearchParams({
              add: "1",
              date: toDateInputValue(utcToWallTime(trip.startsAt, timezone)),
              ...(trip.courseId ? { course: trip.courseId } : {}),
              carryFrom: trip.id,
            }).toString()}`}
            className={buttonClass({
              variant: "secondary",
              size: "sm",
              className: "mt-3",
            })}
          >
            {t("trips.guests.scheduleAnotherDeparture")}
          </Link>
          {actions.carryWaitlistAction &&
          actions.moveSeat?.targets.length &&
          !actions.moveSeat.departed ? (
            <CarryWaitlistForm
              action={actions.carryWaitlistAction}
              targets={actions.moveSeat.targets}
              t={t}
            />
          ) : null}
        </section>
      ) : null}

      <TrainingPlanWithDepth context={context} />
      {context.phase === "filling" ? (
        // One column: the guests, then the ways to fill a seat, as wide as every other phase's
        // cards.
        <div data-filling-layout className="space-y-10">
          {guestsLead ? (
            rosterSection
          ) : (
            // With nobody booked the list draws nothing, so it takes no gap
            // (`mb-0` over the stack's): the fill card leads the column.
            <div className="mb-0">{rosterSection}</div>
          )}
          {fillCard}
        </div>
      ) : (
        rosterSection
      )}
      {acceptsDivers && context.addBand?.open && context.phase !== "filling" ? (
        <section
          id="add-diver"
          aria-label={t("trips.addDiver.heading")}
          className={sectionCardClass({ className: "scroll-mt-24" })}
        >
          <AddDiverGroup context={context} />
        </section>
      ) : null}
      {afterRoster}
    </div>
  );
}

/**
 * Filling's fill card: every way to fill a seat, or, on a departure sold
 * elsewhere (`soldElsewhere`), adding the guests by hand or by paste and
 * whoever asked for this departure, with no past guests to invite and no
 * booking link; there it is drawn only while it has something to say.
 */
function FillingCard({
  context,
  whoWantsInGroups,
}: {
  context: TripRosterContentContext;
  whoWantsInGroups: ReturnType<typeof whoWantsInGroupsOf>;
}) {
  const {
    guests,
    shopSlug,
    shopName,
    locale,
    timezone,
    acceptsDivers,
    mayInviteFromWaitlist,
    mayDiscount,
    currency,
    actions,
  } = context;
  const t = staffTranslator(locale);
  const { trip, demand } = guests;
  const elsewhere = Boolean(context.soldElsewhere);
  // "Add a guest" is the page's one primary, beside the sentence, so the
  // card's own add row is drawn only to hold the open form (`?add=1`).
  const addOpen = acceptsDivers && Boolean(context.addBand?.open);
  // "Offer seats" takes the primary's place while there is somebody to offer
  // (`PhaseHeading` reads the same batch); adding by hand is then a row here.
  const offer = fillingBulkOffer({
    guests,
    canOffer: acceptsDivers && mayInviteFromWaitlist,
    soldElsewhere: elsewhere,
    t,
    locale,
    timezone,
  });
  const addHref =
    acceptsDivers && (addOpen || offer.length > 0) ? (context.addGuestHref ?? null) : null;
  const carry =
    // **One waiting diver is worth carrying too**. The demand banner carries the list instead,
    // except sold elsewhere, where no banner is drawn and the carry stays here.
    (!demand || elsewhere) &&
    isFull(seatsOnSale(trip)) &&
    actions.carryWaitlistAction &&
    actions.moveSeat?.targets.length ? (
      <CarryWaitlistForm
        action={actions.carryWaitlistAction}
        targets={actions.moveSeat.targets}
        t={t}
      />
    ) : null;
  // Sold elsewhere, only who asked for this very departure: the date and
  // anytime leads are other customers to sell seats to.
  const groups = elsewhere
    ? whoWantsInGroups.filter((group) => group.id === "departure")
    : whoWantsInGroups;
  const waiting = groups.reduce(
    (sum, group) => sum + group.rows.length + (group.more?.length ?? 0),
    0,
  );
  // Sold elsewhere there is no link or past guest to offer: with nobody
  // waiting and the form closed, the card would be a bare heading.
  if (elsewhere && waiting === 0 && !addHref && !carry) return null;
  return (
    <StaffIntlProvider locale={locale} timeZone={timezone} namespaces={OFFER_WORDS}>
      <FillSeatsCard
        heading={
          // Sold elsewhere, nothing is said about seats to sell: who asked for
          // this departure, when somebody did, else the add itself.
          elsewhere
            ? waiting > 0
              ? t("trips.whoWantsIn.heading", { count: waiting })
              : t("trips.clock.filling.addGuests")
            : spotsRemaining(seatsOnSale(trip)) > 0
              ? t("trips.clock.filling.fillLast", { count: spotsRemaining(seatsOnSale(trip)) })
              : t("trips.whoWantsIn.heading", { count: waiting })
        }
        groups={groups}
        canOffer={acceptsDivers && mayInviteFromWaitlist}
        bulk={
          acceptsDivers && mayInviteFromWaitlist && !elsewhere
            ? {
                batch: bulkOfferBatch(offer, t, locale),
                locale,
              }
            : null
        }
        discount={
          mayDiscount ? { currencySymbol: currencySymbol(toShopCurrency(currency), locale) } : null
        }
        pastGuests={
          !elsewhere && acceptsDivers && guests.inviteSuggestions
            ? {
                count: guests.inviteSuggestions.total,
                list: (
                  <InviteSuggestionsGroup
                    suggestions={guests.inviteSuggestions}
                    action={actions.invitePastDiverAction}
                    locale={locale}
                    timeZone={timezone}
                  />
                ),
              }
            : null
        }
        addHref={addHref}
        addForm={addOpen ? <AddDiverGroup context={context} /> : null}
        addLabel={elsewhere ? t("trips.clock.filling.typeOrPaste") : undefined}
        bookingLink={!elsewhere}
        carry={carry}
        trip={{
          id: trip.id,
          shopSlug,
          shopName,
          title: trip.title,
          when: formatShortDate(trip.startsAt, locale, timezone),
        }}
        t={t}
      />
    </StaffIntlProvider>
  );
}

/** The mixed-training suggestion and manual diver search beside the roster. */
function AddDiverGroup({ context }: { context: TripRosterContentContext }) {
  const {
    guests,
    shopSlug,
    locale,
    timezone,
    shopRentalItems,
    confirmName,
    confirmEmail,
    confirmPhone,
    actions,
  } = context;
  const seatRequest = context.addBand?.request;
  const { trip, confirmMatches } = guests;
  const picked = seatRequest?.search ?? context.addBand?.person;
  const diverQuery = picked?.query ?? guests.diverQuery;
  const diverCandidates = picked?.candidates ?? guests.diverCandidates;

  return (
    <div id={ADD_A_BOOKING_ID} className="flex scroll-mt-24 flex-col gap-4 px-4 py-4 sm:px-6">
      {seatRequest?.card}
      {context.addBand?.requestGone}
      {context.addBand?.open ? <OpenAddBand /> : null}
      {!isFull(seatsOnSale(trip)) ? (
        <Suspense fallback={null}>
          <MixedTrainingForTrip
            shopId={trip.shopId}
            tripId={trip.id}
            shopSlug={shopSlug}
            locale={locale}
            timeZone={timezone}
          />
        </Suspense>
      ) : null}
      <AddDiverSection
        context={{
          shopSlug,
          full: isFull(seatsOnSale(trip)),
          waitlistOn: guests.waitlistOn,
          query: diverQuery,
          candidates: diverCandidates,
          recentInviteDates: guests.recentInvites,
          tripId: trip.id,
          addBookingAction: actions.addBookingAction,
          addToWaitlistAction: actions.addToWaitlistAction,
          addKnownToWaitlistAction: actions.addKnownToWaitlistAction,
          addExistingDiverAction: actions.addExistingDiverAction,
          offerAction: actions.createDirectTripInvitationAction,
          locale,
          timeZone: timezone,
          confirmName,
          confirmEmail,
          confirmPhone,
          confirmMatches,
          shopRentalItems,
          request: seatRequest?.context,
        }}
      />
      {!isFull(seatsOnSale(trip)) && !seatRequest ? (
        <PasteListSection action={actions.pasteListAction} locale={locale} timeZone={timezone} />
      ) : null}
    </div>
  );
}

/** **Promote and Activity, on Details**. */
export function TripPromoteAndActivity({
  guests,
  shopSlug,
  locale,
  shop,
  tripNotice,
  mayDiscount,
  more,
  recordOnly = false,
  dayOnly = false,
}: {
  recordOnly?: boolean;
  dayOnly?: boolean;
  guests: TripGuests;
  shopSlug: string;
  locale: string;
  /** Its zone for every time here; its currency for a fixed-amount last-minute deal. */
  shop: { id: string; timezone: string; currency: string | null };
  tripNotice?: FormNotice;
  mayDiscount: boolean;
  /** "More for this departure" (`TripMoreDisclosure`), between the two. */
  more?: ReactNode;
}) {
  const t = staffTranslator(locale);
  const timezone = shop.timezone;
  const currency = toShopCurrency(shop.currency);
  const { trip, cancelled, activity, lastMinute } = guests;
  // The value is supplied by the page after the session gate.
  const showPromote = !recordOnly && lastMinute.promos.length > 0 && mayDiscount;
  const canOffer = !cancelled && spotsRemaining(seatsOnSale(trip)) > 0;
  return (
    // A shop's taps and its audit trail, not the departure a staffer prints.
    <div>
      <DisclosureRowList className="empty:hidden">
        {showPromote ? (
          <AutoOpenDetails openOnHash="last-minute-deal" className="group/promote scroll-mt-6">
            <summary className={FOOT_ROW_SUMMARY}>
              <SummaryCaret className="group-open/promote:rotate-90" />
              <span>{t("trips.guests.promoteHeading")}</span>
              <span className="ms-auto text-muted">
                {t("trips.guests.promoteSentCount", { count: lastMinute.promos.length })}
              </span>
            </summary>
            <div className={FOOT_ROW_BODY}>
              <LastMinuteDealSection
                locale={locale}
                tripPath={canOffer ? shopPath(shopSlug, "trips", trip.id) : null}
                promos={lastMinute.promos}
                promoRecipients={lastMinute.promoRecipients}
                timezone={timezone}
                currency={currency}
                status={noticeForForm(tripNotice, "last-minute-deal")}
                leadTime={
                  <Suspense fallback={null}>
                    <DealLeadTime
                      shopId={shop.id}
                      startsAt={trip.startsAt}
                      timeZone={timezone}
                      locale={locale}
                    />
                  </Suspense>
                }
              />
            </div>
          </AutoOpenDetails>
        ) : null}

        {!recordOnly ? <DepartureNoteSection locale={locale} shop={shop} trip={trip} /> : null}

        {more}

        {!dayOnly ? (
          <details id="trip-activity" className="group/activity scroll-mt-6" open={recordOnly}>
            <summary className={FOOT_ROW_SUMMARY}>
              <SummaryCaret className="group-open/activity:rotate-90" />
              <span>{t("trips.guests.activityHeading")}</span>
            </summary>
            <div className={FOOT_ROW_BODY}>
              <ActivityLog
                events={activity.map((event) => ({
                  id: event.id,
                  message: activityLine(t, event),
                  occurredAt: event.occurredAt,
                }))}
                locale={locale}
                timeZone={timezone}
                emptyText={t("trips.guests.noActivity")}
              />
            </div>
          </details>
        ) : null}
      </DisclosureRowList>
      <ScrollToHash />
    </div>
  );
}

/**
 * The demand banner's second door: hand the waiting interests to a departure that is already on the
 * board, including the one just added from "Schedule another departure".
 */
function CarryWaitlistForm({
  action,
  targets,
  t,
}: {
  action: FormAction;
  targets: SeatMove["targets"];
  t: StaffTranslator;
}) {
  return (
    <form action={action} className="mt-4 flex flex-col gap-3">
      <FieldGrid columns={1}>
        <Field label={t("trips.guests.carryWaitlistTo")} htmlFor="carry-waitlist-to">
          <Select id="carry-waitlist-to" name="toTripId" required className={controlClass}>
            {targets.map((target) => (
              <option key={target.id} value={target.id}>
                {carryTargetLabel(target, t)}
              </option>
            ))}
          </Select>
        </Field>
      </FieldGrid>
      <div>
        <SubmitButton
          pendingLabel={t("trips.guests.carryWaitlistPending")}
          className={buttonClass({ variant: "secondary", size: "sm" })}
        >
          {t("trips.guests.carryWaitlist")}
        </SubmitButton>
      </div>
    </form>
  );
}
