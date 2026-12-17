import { GroupLabel } from "@/components/ui/group-label";
import { guardianCoSignedText } from "@/i18n/guardian-labels";
import { rentalFitLineText } from "@/i18n/rental-labels";
import { formatDateTimeTz } from "@/lib/time/format";
import { rentalFitLine } from "@/lib/trips/dive-prep";
import type { RowNotices } from "./roster-row-notices";
import type { RosterSeat } from "./roster-seat";
import { SeatComingAs } from "./SeatComingAs";
import { SeatFootActions } from "./SeatFootActions";
import { SeatLunchNote } from "./SeatLunchNote";
import { SeatNotes } from "./SeatNotes";
import { SeatPickup } from "./SeatPickup";

/** **Reference**: what is merely true about this seat, one tap away. */
/**
 * What `rowReference` reads, and from which builder: the seat's facts and the emergency-contact block `rowNotices` drew. A test builds this
 * without running the chain.
 */
export type RowReferenceInput = Pick<
  RosterSeat,
  | "booking"
  | "person"
  | "t"
  | "offersCreateOrder"
  | "shopSlug"
  | "shopTimezone"
  | "locale"
  | "shopRentalItems"
  | "rentalFitByBooking"
  | "participantTypeCertBookingId"
  | "removeBookingAction"
  | "removeRefusedAboard"
  | "moveSeat"
  | "carriedChartersNote"
  | "removeConfirm"
  | "setParticipantTypeAction"
  | "addNoteAction"
  | "deleteNoteAction"
  | "updatePickupAction"
  | "updateDietaryNoteAction"
  | "currentWaiver"
  | "waiverStatus"
  | "nitrox"
  | "showsPersonDetail"
  | "guardian"
  | "age"
  | "notes"
  | "depthText"
  | "depthShared"
> &
  Pick<RowNotices, "emergencyContactBlock" | "heldEmergencyContactBlock">;

export function rowReference(seat: RowReferenceInput) {
  const {
    booking,
    person,
    t,
    offersCreateOrder,
    shopSlug,
    shopTimezone,
    locale,
    shopRentalItems,
    rentalFitByBooking,
    participantTypeCertBookingId,
    removeBookingAction,
    removeRefusedAboard,
    moveSeat,
    carriedChartersNote,
    removeConfirm,
    setParticipantTypeAction,
    addNoteAction,
    deleteNoteAction,
    updatePickupAction,
    updateDietaryNoteAction,
    currentWaiver,
    waiverStatus,
    nitrox,
    showsPersonDetail,
    guardian,
    age,
    notes,
    depthText,
    depthShared,
    emergencyContactBlock,
    heldEmergencyContactBlock,
  } = seat;
  const reference = (
    <>
      {showsPersonDetail ? null : (
        // Said, not silently blank: a panel with no contact and no sizes reads as a diver who has
        // none, which is a wrong fact rather than an absent one.
        <p className="mb-4 text-sm text-muted">{t("trips.roster.identityWithheldDetails")}</p>
      )}
      <p className="mb-3 text-sm font-semibold">{t("trips.roster.contactHeading")}</p>
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {showsPersonDetail ? (
          <div>
            <GroupLabel as="p">{t("trips.roster.diverColumnHeading")}</GroupLabel>
            <p className="mt-1 text-sm text-muted">
              <span className="[overflow-wrap:anywhere]">
                {person.email ?? t("trips.roster.noEmailOnFile")}
              </span>
              {age !== null ? (
                <span className="tabular-nums">
                  {" · "}
                  {t("trips.roster.ageYears", { age })}
                </span>
              ) : null}
            </p>
          </div>
        ) : null}
        {showsPersonDetail ? emergencyContactBlock : heldEmergencyContactBlock}
      </div>
      <p className="mt-5 mb-3 text-sm font-semibold">{t("trips.roster.preparationHeading")}</p>
      <div className="grid gap-x-8 gap-y-5 sm:grid-cols-2">
        {showsPersonDetail &&
        currentWaiver?.completedAt &&
        (waiverStatus === "signed" || waiverStatus === "guardian_missing") ? (
          <div>
            <GroupLabel as="p">{t("trips.roster.waiverColumnHeading")}</GroupLabel>
            <p className="mt-1 text-sm text-muted">
              {currentWaiver.signatureMethod === "in_person_attested"
                ? t("trips.roster.signedPaper", {
                    date: formatDateTimeTz(currentWaiver.completedAt, locale, shopTimezone),
                  })
                : currentWaiver.signatureMethod === "imported"
                  ? t("trips.roster.signedImported", {
                      date: formatDateTimeTz(currentWaiver.completedAt, locale, shopTimezone),
                    })
                  : t("trips.roster.signedPlain", {
                      date: formatDateTimeTz(currentWaiver.completedAt, locale, shopTimezone),
                    })}
            </p>
            {/* A minor's release names who co-signed it (ADR
                20260907-guardian-co-signature) — the same sentence the
                manifest and the signature log use. */}
            {guardian ? (
              <p className="mt-1 text-sm text-muted">{guardianCoSignedText(t, guardian)}</p>
            ) : null}
          </div>
        ) : null}

        {showsPersonDetail ? (
          <div>
            <GroupLabel as="p">{t("trips.roster.rentalFitColumnHeading")}</GroupLabel>
            <p className="mt-1 text-sm text-muted">
              {rentalFitLineText(
                t,
                locale,
                rentalFitLine(
                  rentalFitByBooking.get(booking.id) ?? null,
                  shopRentalItems,
                  booking.participantType,
                ),
              )}
            </p>
            {nitrox ? (
              <p className="mt-1 text-sm font-medium text-primary">
                {nitrox.approved
                  ? t("trips.roster.nitroxApproved")
                  : t("trips.roster.nitroxUnverified")}
              </p>
            ) : null}
          </div>
        ) : null}

        {depthShared && depthText !== null ? (
          <div>
            <GroupLabel as="p">{t("trips.roster.depthChip")}</GroupLabel>
            <p className="mt-1 text-sm text-muted">{depthText}</p>
          </div>
        ) : null}

        <SeatPickup booking={booking} t={t} updatePickupAction={updatePickupAction} />
        <SeatLunchNote booking={booking} t={t} updateAction={updateDietaryNoteAction} />
      </div>

      {setParticipantTypeAction ? (
        <SeatComingAs
          booking={booking}
          t={t}
          certRefused={participantTypeCertBookingId === booking.id}
          setParticipantTypeAction={setParticipantTypeAction}
        />
      ) : null}

      <SeatNotes
        bookingId={booking.id}
        notes={notes}
        t={t}
        locale={locale}
        shopTimezone={shopTimezone}
        addNoteAction={addNoteAction}
        deleteNoteAction={deleteNoteAction}
      />

      <SeatFootActions
        booking={booking}
        person={person}
        t={t}
        shopSlug={shopSlug}
        offersCreateOrder={offersCreateOrder}
        removeBookingAction={removeBookingAction}
        aboardAtSea={removeRefusedAboard}
        moveSeat={moveSeat}
        carriedChartersNote={carriedChartersNote}
        removeConfirm={removeConfirm}
      />
    </>
  );
  // The row's one disclosure control, pinned to the header line's trailing edge in the same spot on
  // every row.
  return { reference };
}
