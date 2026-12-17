import { listStaffCredentials } from "@/db/accounts/staff-credentials";
import type { AppDb } from "@/db/client";
import { listShopStaff } from "@/features/accounts/staff-accounts";

/** The team page's question in one call: the shop's staff and their credentials. */
export async function getTeamSettingsPage(db: AppDb, shopId: string) {
  const [staff, credentials] = await Promise.all([
    listShopStaff(db, shopId),
    listStaffCredentials(db, shopId),
  ]);
  return { staff, credentials };
}
