import { redirect } from "next/navigation";
import { lostItemRowAction } from "@/app/actions/lost-items";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { DiveDayIcon } from "@/components/DiveDayIcon";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { listOpenLostItems } from "@/features/day/lost-items";
import { fill } from "@/i18n/fill";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { formatShortDate } from "@/lib/time/format";
import type { StaffPageBodyProps } from "../_components/declare-staff-page";
import { LostItemRow } from "../_components/lost-found/LostItemRow";

/**
 * **Lost and found**: everything crews found aboard that has not gone home yet,
 * across every departure, newest first.
 */
export async function LostFoundPageBody({
  surface: { db, shop },
  params: { shopSlug },
}: StaffPageBodyProps<{ shopSlug: string }>) {
  // Switched off on the Features page: no list, and no error either.
  if (!shop.lostFoundEnabled) redirect(shopPath(shopSlug, "schedule", "board"));
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const items = await listOpenLostItems(db, shop.id);
  const tripLine = t.raw("desk.lostFound.tripLine");
  return (
    <StaffPage width="reading">
      <ShopPageHeader title={t("shared.shopNavLinks.lostFound")} />
      {items.length === 0 ? (
        <div className="py-16 text-center">
          <div className="mx-auto mb-4 grid size-16 place-items-center rounded-full bg-primary-tint text-primary">
            <DiveDayIcon name="empty" className="size-8" />
          </div>
          <h2 className="font-medium">{t("desk.lostFound.empty")}</h2>
        </div>
      ) : (
        <StaffIntlProvider
          locale={locale}
          timeZone={shop.timezone}
          namespaces={["desk.lostFound", "shared.shopSections.more"]}
        >
          <ul className="divide-y divide-border" data-testid="lost-found-list">
            {items.map((item) => (
              <LostItemRow
                key={item.id}
                item={item}
                context={fill(tripLine, {
                  title: item.tripTitle,
                  date: formatShortDate(item.tripStartsAt, locale, shop.timezone),
                })}
                action={lostItemRowAction.bind(null, item.tripId)}
              />
            ))}
          </ul>
        </StaffIntlProvider>
      )}
    </StaffPage>
  );
}
