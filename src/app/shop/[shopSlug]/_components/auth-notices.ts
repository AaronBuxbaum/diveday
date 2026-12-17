import { ownerOrManagerWords, type StaffWords } from "@/i18n/shared-sentences";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import type { TodayRefusalNotice } from "@/lib/platform/staff-notices";

// The words for every `TodayRefusalNotice` (`src/lib/platform/staff-notices.ts`), in
// `shared.refusal.*`: a code with no entry here is a compile error.
export const AUTH_NOTICES: Record<TodayRefusalNotice, StaffMessageKey | StaffWords> = {
  "waivers-not-authorized": "shared.refusal.waiversNotAuthorized",
  "export-not-authorized": "shared.refusal.exportNotAuthorized",
  "reports-not-authorized": "shared.refusal.reportsNotAuthorized",
  "settings-not-authorized": "shared.refusal.settingsNotAuthorized",
  // These four used to land on Settings, which was the nearest parent that could explain them.
  "team-not-authorized": "shared.refusal.teamNotAuthorized",
  "import-not-authorized": "shared.refusal.importNotAuthorized",
  "backup-not-authorized": ownerOrManagerWords("backup"),
  "whatsapp-not-authorized": ownerOrManagerWords("whatsapp"),
  "promos-not-authorized": "shared.refusal.promosNotAuthorized",
  "integrations-not-authorized": ownerOrManagerWords("integrations"),
  "billing-not-authorized": "shared.refusal.billingNotAuthorized",
  "day-blowout-not-authorized": "shared.refusal.dayBlowoutNotAuthorized",
  "activity-not-authorized": "shared.refusal.activityNotAuthorized",
};
