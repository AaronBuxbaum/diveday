import { SectionTabs } from "@/components/SectionTabs";
import type { StaffMessageKey } from "@/i18n/staff-messages";
import { type Role, staffDestinationGates } from "@/lib/accounts/authz";
import {
  STAFF_DESTINATION_LABEL_KEYS,
  STAFF_SECTION_TAB_LABEL_KEYS,
  STAFF_SECTION_TABS,
  type StaffDestinationId,
  staffDestinationHref,
  staffSectionTabs,
  staffShopRoot,
  type TabbedStaffSection,
} from "@/lib/platform/staff-destinations";
import { type ShopSwitchFlags, shopSwitchesOn } from "@/lib/shop-setup/shop-features";

/**
 * Inbox's and Money's tabs, read from the destination registry with the
 * viewer's own gates and the shop's switches — so a tab never offers a page
 * the nav would hide, and each tab says what the nav's search calls that page.
 */
export function StaffSectionTabs({
  section,
  current,
  roles,
  shop,
  t,
}: {
  section: TabbedStaffSection;
  current: StaffDestinationId;
  roles: readonly Role[] | undefined;
  /** The shop, for its slug and its Features-page switches: a tab whose feature is off is absent. */
  shop: ShopSwitchFlags & { slug: string };
  t: (key: StaffMessageKey) => string;
}) {
  const root = staffShopRoot(shop.slug);
  return (
    <SectionTabs
      label={t(`shared.shopSections.${section}`)}
      current={current}
      tabs={staffSectionTabs(section, staffDestinationGates(roles), shopSwitchesOn(shop)).map(
        (destination) => ({
          id: destination.id,
          href: staffDestinationHref(root, destination),
          label: t(
            STAFF_SECTION_TAB_LABEL_KEYS[destination.id] ??
              STAFF_DESTINATION_LABEL_KEYS[destination.id],
          ),
        }),
      )}
    />
  );
}

/**
 * The tabs in a `loading.tsx`, which cannot know the viewer: drawn at the
 * full count, the shape an owner sees.
 */
export function StaffSectionTabsSkeleton({ section }: { section: TabbedStaffSection }) {
  return <SectionTabs pending count={STAFF_SECTION_TABS[section].length} />;
}
