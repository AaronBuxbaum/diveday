import type { AppDb } from "@/db/client";
import { listSiteBottomTimeOverrides } from "@/db/sites/dive-sites";

export async function getDockDayPage(db: AppDb, shopId: string) {
  return { siteBottomTimeOverrides: await listSiteBottomTimeOverrides(db, shopId) };
}
