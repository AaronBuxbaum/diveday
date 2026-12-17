import { LedgerRow } from "@/components/ui/ledger";
import type { AppDb } from "@/db/client";
import { liveReleaseIsSample } from "@/features/shop-setup/first-run";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { canManageWaiverTemplates, type Role } from "@/lib/accounts/authz";
import { shopPath } from "@/lib/platform/staff-notices";

/**
 * **"Read your release", standing on Today until the shop does**. The checklist above goes the
 * moment a first departure is saved, and an owner who adds a boat first would never see its release
 * step again while divers keep signing DiveDay's sample.
 */
export async function ReleaseStillSample({
  db,
  shop,
  roles,
  firstRun,
  t,
}: {
  db: AppDb;
  shop: { id: string; slug: string; isDemo: boolean };
  roles: readonly Role[] | undefined;
  /** The first-run checklist is on screen, and holds this step itself. */
  firstRun: boolean;
  t: StaffTranslator;
}) {
  if (shop.isDemo || firstRun || !canManageWaiverTemplates(roles)) return null;
  if (!(await liveReleaseIsSample(db, shop.id))) return null;
  return (
    // `mb-10`, the gap between the spine's own sections: "Needs you" below
    // sat on this row's hairline with no air (`today-first-bookable`).
    <ul className="mt-6 mb-10">
      <LedgerRow
        href={`${shopPath(shop.slug, "settings", "waivers")}#release`}
        linkLabel={t("shopHome.firstRun.releaseAction")}
      >
        <div className="min-w-0">
          <p className="font-medium">{t("shopHome.firstRun.releaseTitle")}</p>
          <p className="mt-0.5 text-sm text-muted">{t("shopHome.firstRun.releaseBody")}</p>
        </div>
      </LedgerRow>
    </ul>
  );
}
