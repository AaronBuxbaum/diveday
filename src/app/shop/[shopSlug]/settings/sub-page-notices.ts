import type { StaffTranslator } from "@/i18n/staff-messages";
import type { NoticeMessages } from "@/lib/platform/staff-notices";
import type { BillingNotice } from "./billing/actions";
import type { EmergencyReferenceNotice } from "./boat-actions";
import type { DockDayNotice } from "./dock-day/actions";
import type { DivePackageNotice } from "./package-actions";
import type { RentalsNotice } from "./rental-actions";
import type { ProfileNotice } from "./website-actions";

/** What each settings sub-page says back after a write. */
/** `/settings/rentals` — `saveRentalsAction`. */
export function rentalsNoticeMessages(t: StaffTranslator): NoticeMessages<RentalsNotice> {
  return {
    "rentals-saved": { tone: "success", text: t("settings.main.notice.rentalsSaved") },
    "rental-prices-invalid": {
      tone: "danger",
      text: t("settings.main.notice.rentalPricesInvalid"),
    },
    "rental-terms-invalid": { tone: "danger", text: t("settings.main.notice.rentalTermsInvalid") },
    "regulator-service-invalid": {
      tone: "danger",
      text: t("settings.main.notice.regulatorServiceInvalid"),
    },
    "nitrox-fill-invalid": { tone: "danger", text: t("settings.main.notice.nitroxFillInvalid") },
  };
}

/** `/settings/emergency-reference` — `saveEmergencyReferenceAction`. */
export function emergencyReferenceNoticeMessages(
  t: StaffTranslator,
): NoticeMessages<EmergencyReferenceNotice> {
  return {
    "emergency-saved": { tone: "success", text: t("settings.main.notice.emergencySaved") },
    "shore-alert-invalid": { tone: "danger", text: t("settings.main.notice.shoreAlertInvalid") },
    "shore-alert-consent-missing": {
      tone: "danger",
      text: t("settings.main.notice.shoreAlertConsentMissing"),
    },
    "shore-alert-confirmation-sent": {
      tone: "success",
      text: t("settings.main.notice.shoreAlertConfirmationSent"),
    },
    "shore-alert-confirmation-not-sent": {
      tone: "warning",
      text: t("settings.main.notice.shoreAlertConfirmationNotSent"),
    },
    "shore-alert-saved-demo": {
      tone: "success",
      text: t("settings.main.notice.shoreAlertSavedDemo"),
    },
    "shore-alert-cleared": { tone: "success", text: t("settings.main.notice.shoreAlertCleared") },
  };
}

/** `/settings/dock-day` — `saveDockDayAction`: one success, and each section's own refusal. */
export function dockDayNoticeMessages(t: StaffTranslator): NoticeMessages<DockDayNotice> {
  return {
    "dock-day-saved": { tone: "success", text: t("settings.dockDay.saved") },
    "dock-invalid": { tone: "danger", text: t("settings.main.notice.dockInvalid") },
    "turnaround-invalid": { tone: "danger", text: t("settings.main.notice.turnaroundInvalid") },
    "crew-lead-invalid": { tone: "danger", text: t("settings.main.notice.crewLeadInvalid") },
    "desk-payment-invalid": { tone: "danger", text: t("settings.main.notice.deskPaymentInvalid") },
  };
}

/** `/settings/profile` — `saveProfileAction`. */
export function profileNoticeMessages(t: StaffTranslator): NoticeMessages<ProfileNotice> {
  return {
    "profile-saved": { tone: "success", text: t("settings.main.notice.profileSaved") },
    "profile-invalid": { tone: "danger", text: t("settings.main.notice.profileInvalid") },
    "pick-gone": { tone: "danger", text: t("settings.main.notice.pickGone") },
  };
}

/** Promos' packages section — `createDivePackageAction`, `deleteDivePackageAction`. */
export function divePackageNoticeMessages(t: StaffTranslator): NoticeMessages<DivePackageNotice> {
  return {
    "package-saved": { tone: "success", text: t("settings.main.notice.packageSaved") },
    "package-deleted": { tone: "success", text: t("settings.main.notice.packageDeleted") },
    "package-invalid": { tone: "danger", text: t("settings.main.notice.packageInvalid") },
  };
}

/**
 * `/settings/billing` — `startBillingCheckoutAction`, `openBillingPortalAction`, and Checkout's own
 * success redirect.
 */
export function billingNoticeMessages(t: StaffTranslator): NoticeMessages<BillingNotice> {
  return {
    "card-added": { tone: "success", text: t("billing.notice.cardAdded") },
    "not-configured": { tone: "danger", text: t("billing.notice.notConfigured") },
    unavailable: { tone: "danger", text: t("billing.notice.unavailable") },
    demo: { tone: "danger", text: t("billing.notice.demo") },
    pending: { tone: "neutral", text: t("billing.notice.pending") },
  };
}
