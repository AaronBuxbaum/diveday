import { redirect } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { can } from "@/lib/accounts/authz";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { NewSitePanel } from "../_components/NewSitePanel";

export async function NewDiveSitePageBody({
  surface,
  params: { shopSlug },
}: StaffPageBodyProps<{ shopSlug: string }>) {
  if (!can(surface.session.user.roles, "editDiveSites")) redirect(`/shop/${shopSlug}/dive-sites`);
  const locale = await requestLocale(surface.shop.defaultLocale);
  const t = staffTranslator(locale);
  return (
    <StaffPage width="reading">
      <ShopPageHeader
        title={t("diveSites.new.title")}
        description={t("diveSites.new.description")}
      />
      <div className="mt-8">
        <NewSitePanel surface={surface} t={t} locale={locale} />
      </div>
    </StaffPage>
  );
}
