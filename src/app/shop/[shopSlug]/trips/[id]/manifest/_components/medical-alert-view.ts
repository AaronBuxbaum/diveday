import type { AlertSeat, MedicalAlertResult } from "@/features/boarding/medical-alert-reveal";
import type { StaffTranslator } from "@/i18n/staff-messages";

/** What a diver row's medical alert block needs. */
export type MedicalAlertView = {
  /** The seat's bound reveal, for a reader allowed the words on this departure. */
  show?: () => Promise<MedicalAlertResult>;
  /** Said to a reader who may not read it: who can, and to ask one of them. */
  unreadable: string;
  /** Keeps the revealed words through closing and reopening the sheet. */
  keepAs: string;
  /** This seat on the device's saved copy, for the no-signal fallback. */
  savedSeat: AlertSeat;
  /** "Emergency: show the alert", for a reader the crew rule refuses, until the trip's days end. */
  emergency?: () => Promise<MedicalAlertResult>;
};

/**
 * **The medical alert on this row, for this reader** (H-20261023-medical-alert-for-the).
 * Every staffer sees the chip; `show` is bound (`bindManifestActions`) only
 * when `canPersonReadMedicalAlertOnTrip` admitted the reader, and each tap
 * re-checks on the server. Others are told who can read it (the owner, a
 * manager, or crew a manager put on this departure) and to ask one of them.
 * No names: a crew member who rostered themselves is on the crew list and
 * still cannot read it.
 */
export function medicalAlertView({
  show,
  emergencyShow,
  tripId,
  bookingId,
  t,
}: {
  show: (() => Promise<MedicalAlertResult>) | undefined;
  /** Bound only when `show` is not: a staffer the crew rule refuses, until the trip's days end. */
  emergencyShow: (() => Promise<MedicalAlertResult>) | undefined;
  tripId: string;
  bookingId: string;
  t: StaffTranslator;
}): MedicalAlertView {
  return {
    show,
    unreadable: t("manifest.medicalAlertReaders"),
    keepAs: `${tripId}:${bookingId}`,
    savedSeat: { tripId, bookingId },
    emergency: show ? undefined : emergencyShow,
  };
}
