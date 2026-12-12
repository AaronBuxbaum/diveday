import { notFound, redirect } from "next/navigation";
import { getHowItWentPage } from "@/features/day/how-it-went";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { HowItWentSheet } from "./HowItWentSheet";

/**
 * **How it went** (glossary): one departure's short account for the owner,
 * as a sheet, so it prints ink-light and reads the same on screen. The gate is
 * the departure log's; a refusal lands on the shop home with its reason.
 */
export async function PageBody({
  surface: { session, db, shop },
  params: { shopSlug, id: tripId },
}: StaffPageBodyProps<{ shopSlug: string; id: string }>) {
  const result = await getHowItWentPage(db, shop.id, tripId, session.user.personId);
  if (!result.allowed) redirect(noticeUrl(shopPath(shopSlug), "log-not-authorized"));
  if (!result.page) notFound();
  const locale = await requestLocale(shop.defaultLocale);
  return (
    <HowItWentSheet
      page={result.page}
      shop={shop}
      shopSlug={shopSlug}
      tripId={tripId}
      locale={locale}
      t={staffTranslator(locale)}
      printedAt={nowDate()}
      printedBy={session.user.name}
    />
  );
}
