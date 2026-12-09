import { canPersonManagePaymentSettings, canPersonManageStaffAccounts } from "@/db/accounts/authz";
import type { AppDb } from "@/db/client";
import { assistAllowanceFor, assistDarkReasonFor } from "@/features/ai/assists";

export { canPersonManageShopSettings } from "@/db/accounts/authz";

/**
 * The Features page's question in one call: which gated rows this person may
 * switch, why assists are dark, and what this month has spent of the shop's AI
 * allowance. Neither read fails the page: a dark reason that throws comes back
 * as "unread", an allowance as null.
 */
export async function getFeaturesPage(db: AppDb, shopId: string, personId: string) {
  const [payments, team, dark, allowance] = await Promise.all([
    canPersonManagePaymentSettings(db, shopId, personId),
    canPersonManageStaffAccounts(db, shopId, personId),
    assistDarkReasonFor(db, shopId).catch(() => "unread" as const),
    assistAllowanceFor(db, shopId).catch(() => null),
  ]);
  return { can: { payments, team }, dark, allowance };
}
