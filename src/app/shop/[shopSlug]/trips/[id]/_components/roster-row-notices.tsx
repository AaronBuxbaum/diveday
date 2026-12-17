import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { INSET_NOTE_CLASS } from "@/components/ui/card";
import { InlineConfirm } from "@/components/ui/InlineConfirm";
import { STAFF_RE_ENTRY_KEYS } from "@/features/trips/dive-intent";
import { diveRecencyText } from "@/i18n/readiness-labels";
import { isDiver } from "@/lib/bookings/participant-types";
import { diveRecencyIsNotable } from "@/lib/certifications/dive-recency";
import { heldSeatBlockers } from "@/lib/people/identity-match";
import { shopPath } from "@/lib/platform/staff-notices";

import type { RosterSeat } from "./roster-seat";
import { SeatEmergencyContact } from "./SeatEmergencyContact";

/** What stands in the open under the name: an emergency contact, a returning diver's ask, years dry, and a flagged medical answer's actions. */
/**
 * What `rowNotices` reads, and from which builder: the notices read the seat's own facts and nothing a builder before it drew. A test
 * builds this without running the chain.
 */
export type RowNoticesInput = Pick<
  RosterSeat,
  | "booking"
  | "person"
  | "t"
  | "arrival"
  | "shopSlug"
  | "readinessByBooking"
  | "sendNewWaiverAction"
  | "saveEmergencyContactAction"
  | "readiness"
  | "currentWaiver"
  | "waiverStatus"
  | "refusalRetired"
  | "identityUnconfirmed"
  | "showsPersonDetail"
  | "holdOpen"
>;

export function rowNotices(seat: RowNoticesInput) {
  const {
    booking,
    person,
    t,
    arrival,
    shopSlug,
    readinessByBooking,
    sendNewWaiverAction,
    saveEmergencyContactAction,
    readiness,
    currentWaiver,
    waiverStatus,
    refusalRetired,
    identityUnconfirmed,
    showsPersonDetail,
    holdOpen,
  } = seat;
  const emergencyContactBlock = (
    <SeatEmergencyContact
      bookingId={booking.id}
      contact={{ name: person.emergencyContactName, phone: person.emergencyContactPhone }}
      holdOpen={holdOpen}
      t={t}
      saveEmergencyContactAction={saveEmergencyContactAction}
    />
  );

  // **With the hold's reason in the open, its particulars wait behind the row**. The reason line
  // says what a crew must read before the diver boards; *which* questions were answered yes —
  // health data about the person — waits behind the row's mark, on the desk and off it alike.
  const reEntryNote = (
    <>
      {booking.reEntryAsk && !arrival ? (
        <p className={`mt-3 ${INSET_NOTE_CLASS}`}>{t(STAFF_RE_ENTRY_KEYS[booking.reEntryAsk])}</p>
      ) : null}
    </>
  );
  /**
   * **The row's lines of why**, so the Trip page never reads as a wall of open panels. Danger for a
   * blocker, warning for an advisory.
   */
  // Currency is a diver's question (ADR 20261007-participant-types).
  const recencyText =
    isDiver(booking.participantType) && diveRecencyIsNotable(booking.lastDivedBand)
      ? diveRecencyText(t, booking.lastDivedBand)
      : null;
  /**
   * **A medical hold is a reason line with its doors under it.** Which questions were answered
   * yes waits behind the row's mark with the rest of the seat's health detail.
   */
  const linkAction = buttonClass({ variant: "link", size: "sm", flush: true });
  const medicalActions =
    waiverStatus === "medical_review" || waiverStatus === "medical_not_cleared" ? (
      <>
        {currentWaiver && showsPersonDetail ? (
          <Link
            href={shopPath(shopSlug, "divers", person.id, "waivers", currentWaiver.id)}
            className={linkAction}
          >
            {t("trips.roster.viewSignedRecord")}
          </Link>
        ) : null}
        {waiverStatus === "medical_review" ? (
          <Link href={`${shopPath(shopSlug, "divers", person.id)}#waiver`} className={linkAction}>
            {t("trips.roster.recordPhysicianClearance")}
          </Link>
        ) : null}
        {waiverStatus === "medical_not_cleared" && !refusalRetired && sendNewWaiverAction ? (
          <form action={sendNewWaiverAction}>
            <input type="hidden" name="bookingId" value={booking.id} />
            <InlineConfirm
              triggerLabel={t("trips.roster.sendNewWaiver")}
              message={t("trips.roster.sendNewWaiverMessage", { name: person.fullName })}
              confirmLabel={t("trips.roster.sendNewWaiverConfirm")}
              cancelLabel={t("words.dismiss.neverMind")}
              pendingLabel={t("words.busy.sending")}
              triggerClassName={linkAction}
              confirmClassName={buttonClass({ variant: "primary", size: "sm" })}
            />
          </form>
        ) : null}
      </>
    ) : null;
  /**
   * **A new release can clear a diver a physician refused, and the row says so.** A warning, not a
   * blocker, on Ready rows too, with the refused record one tap away.
   */
  const earlierRefusal = showsPersonDetail
    ? (readinessByBooking.get(booking.id)?.overriddenRefusal ?? null)
    : null;
  /**
   * **A clean release stood over a referral no physician answered, and the
   * row says so the same way** (amending H-20261007-after-physician-says-no): the override stands,
   * and the warning links back to the referral.
   * Never alongside the refusal line for one record (`overriddenReferral`
   * leaves refusals out), and withheld on a held seat for the same reason.
   */
  const earlierReferral = showsPersonDetail
    ? (readinessByBooking.get(booking.id)?.overriddenReferral ?? null)
    : null;
  // What withholding dropped is still said to exist, never which: the
  // manifest's rule.
  const moreHoldsBehindConfirmation =
    identityUnconfirmed &&
    readiness !== undefined &&
    readiness.status !== "ready" &&
    heldSeatBlockers(readiness.blockers).length < readiness.blockers.length;
  return {
    emergencyContactBlock,
    // A held seat's own contact: the person on the seat may not
    // be the matched record's, so the desk writes theirs onto the booking.
    heldEmergencyContactBlock: identityUnconfirmed ? (
      <SeatEmergencyContact
        bookingId={booking.id}
        contact={{
          name: booking.heldEmergencyContactName ?? null,
          phone: booking.heldEmergencyContactPhone ?? null,
        }}
        held
        holdOpen={holdOpen}
        t={t}
        saveEmergencyContactAction={saveEmergencyContactAction}
      />
    ) : null,
    reEntryNote,
    recencyText,
    linkAction,
    medicalActions,
    earlierRefusal,
    earlierReferral,
    moreHoldsBehindConfirmation,
  };
}

export type RowNotices = ReturnType<typeof rowNotices>;
