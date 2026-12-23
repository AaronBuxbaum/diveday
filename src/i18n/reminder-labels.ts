import type { ReminderActionCode } from "@/lib/boarding/readiness-summary";
import type { DiverMessageKey, DiverTranslator } from "./messages";

/**
 * Every `ReminderActionCode` `reminderReadiness()` (src/lib/boarding/readiness-summary.ts)
 * can name as a diver's outstanding to-do before the dock, resolved here —
 * never earlier. Consumed by both the reminder email
 * (`src/lib/messages/notifications/email.ts`) and the reminder SMS (`src/features/messages/reminders.ts`),
 * so the same imperative reads identically in both channels (docs ADR
 * 20260731-per-person-notification-locale).
 */
const REMINDER_ACTION_KEYS: Record<ReminderActionCode, DiverMessageKey> = {
  waiver_not_sent: "notifications.reminderAction.waiverNotSent",
  waiver_seal_failed: "notifications.reminderAction.waiverNotSent",
  medical_not_cleared: "notifications.reminderAction.medicalNotCleared",
  guardian_signature_missing: "notifications.reminderAction.guardianSignatureMissing",
  waiver_pending: "notifications.reminderAction.waiverPending",
  // Names the expiry rather than repeating "Sign your waiver": the diver is
  // holding a link they may already have found dead, and a reminder that
  // ignores that reads as the shop not having noticed. The fresh link lives one
  // tap away on the readiness page the same message links to — never in the
  // reminder itself (see `REMINDER_ACTION_CODES`).
  waiver_lapsed: "notifications.reminderAction.waiverLapsed",
  waiver_runs_out: "notifications.reminderAction.waiverRunsOut",
  course_form_unsigned: "notifications.reminderAction.courseFormUnsigned",
  course_form_guardian_missing: "notifications.reminderAction.courseFormGuardianMissing",
  certification_missing: "notifications.reminderAction.certificationMissing",
  certification_insufficient: "notifications.reminderAction.certificationInsufficient",
  certification_self_declared: "notifications.reminderAction.certificationSelfDeclared",
  nitrox_self_declared: "notifications.reminderAction.nitroxSelfDeclared",
  specialty_missing: "notifications.reminderAction.specialtyMissing",
  nitrox_missing: "notifications.reminderAction.nitroxMissing",
  payment_due: "notifications.reminderAction.paymentDue",
};

/** A reminder's outstanding-item imperative, e.g. "Sign your waiver". */
export function reminderActionText(t: DiverTranslator, code: ReminderActionCode): string {
  return t(REMINDER_ACTION_KEYS[code]);
}
