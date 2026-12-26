import { MedicalAlertReader } from "@/app/shop/[shopSlug]/_components/MedicalAlertReader";
import { SectionCard } from "@/components/ui/card";
import type { MedicalAlertResult } from "@/features/boarding/medical-alert-reveal";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { formatDateTimeTz } from "@/lib/time/format";

const MEDICAL_ALERT_REVEAL_WORDS = [
  "manifest.medicalAlertShow",
  "manifest.medicalAlertShowing",
  "manifest.medicalAlertShowHint",
  "manifest.medicalAlertShowFailed",
  "manifest.medicalAlertNotReviewed",
  "manifest.medicalAlertNoSignal",
  "manifest.medicalAlertFromSavedCopy",
  "manifest.medicalAlertEmergencyOffer",
  "manifest.medicalAlertEmergencyConfirmBody",
  "manifest.medicalAlertEmergencyConfirm",
  "manifest.medicalAlertEmergencyCancel",
  "manifest.medicalAlertEmergencyNoSignal",
  "manifest.medicalAlertEmergencyNotYet",
  "manifest.medicalAlertEmergencyClosed",
] as const;

/**
 * **The medical alert for the crew, on the signed record**. An owner or manager reads the words
 * behind "Show the alert", which records the read; every other staffer reads that one is on file.
 * Never a gate, so it sits below the medical card, not in it.
 */
export function MedicalAlertCard({
  onFile,
  show,
  identityHeld,
  erasedAt,
  signatureMethod,
  locale,
  timezone,
  t,
}: {
  onFile: boolean;
  /** Bound for an owner or manager only. */
  show: (() => Promise<MedicalAlertResult>) | undefined;
  identityHeld: boolean;
  erasedAt: Date | null;
  signatureMethod: string | null;
  locale: string;
  timezone: string;
  t: StaffTranslator;
}) {
  const heading = t("waiversStaff.record.medicalAlertHeading");
  const note = identityHeld
    ? t("waiversStaff.record.medicalAlertHeld")
    : erasedAt
      ? t("waiversStaff.record.medicalAlertErased", {
          date: formatDateTimeTz(erasedAt, locale, timezone),
        })
      : onFile
        ? null
        : signatureMethod === "in_person_attested"
          ? t("waiversStaff.record.medicalAlertPaper")
          : signatureMethod === "imported"
            ? t("waiversStaff.record.medicalAlertImported")
            : t("waiversStaff.record.medicalAlertNone");
  return (
    <SectionCard title={heading}>
      {note ? (
        <p className="text-sm text-muted">{note}</p>
      ) : (
        <StaffIntlProvider
          locale={locale}
          timeZone={timezone}
          namespaces={MEDICAL_ALERT_REVEAL_WORDS}
        >
          <MedicalAlertReader
            show={show}
            unreadable={t("waiversStaff.record.medicalAlertOnFile")}
          />
        </StaffIntlProvider>
      )}
    </SectionCard>
  );
}
