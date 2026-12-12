import { ShopPageHeader } from "@/components/ShopPageHeader";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { StaffPage } from "../../_components/StaffPage";
import { StaffSectionTabs } from "../../_components/StaffSectionTabs";
import { CourseFollowUps, LadderNotice } from "../_components/CourseFollowUps";

export async function CourseFollowUpPageBody({
  surface: { db, shop, session },
  searchParams: { notice },
}: StaffPageBodyProps<{ shopSlug: string }, { notice?: string }>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  return (
    <StaffPage width="full">
      <ShopPageHeader title={t("shared.shopSections.courses")} />
      <StaffSectionTabs
        section="courses"
        current="courseFollowUp"
        roles={session.user.roles}
        shop={shop}
        t={t}
      />
      <LadderNotice notice={notice} t={t} />
      <CourseFollowUps db={db} shop={shop} locale={locale} t={t} />
    </StaffPage>
  );
}
