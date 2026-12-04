import type { Shop } from "@/db/schema";
import type { FirstRunFacts } from "@/features/shop-setup/first-run";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { canManageShopSettings, type Role } from "@/lib/accounts/authz";
import { FirstRunChecklist } from "./FirstRunChecklist";
import { hideFirstRunAction } from "./first-run-actions";
import { firstRunChecklistCopy } from "./first-run-copy";

/**
 * **The setup checklist as Today composes it**: the persisted steps, its words, and the Hide
 * door for a reader who may hide it for the whole shop (desk-ops-01).
 */
export function TodayFirstRun({
  firstRun,
  shop,
  shopSlug,
  scheduleUrl,
  roles,
  t,
}: {
  firstRun: FirstRunFacts;
  shop: Shop;
  shopSlug: string;
  /** Absolute when the app knows its origin, the path otherwise. */
  scheduleUrl: string;
  roles: readonly Role[];
  t: StaffTranslator;
}) {
  return (
    <FirstRunChecklist
      shopSlug={shopSlug}
      scheduleUrl={scheduleUrl}
      {...firstRun.steps}
      hideAction={
        canManageShopSettings(roles) ? hideFirstRunAction.bind(null, shopSlug) : undefined
      }
      copy={firstRunChecklistCopy(t, shop, {
        diveSiteCount: firstRun.steps.diveSiteCount,
        doneCount: firstRun.doneCount,
        privateTripTitle: firstRun.steps.privateTrip?.title ?? null,
        switchingFrom: firstRun.steps.switchingFrom,
      })}
    />
  );
}
