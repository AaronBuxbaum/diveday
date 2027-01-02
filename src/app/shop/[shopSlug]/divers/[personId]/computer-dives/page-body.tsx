import { notFound, redirect } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { historyComputerDives } from "@/features/after-the-dive/computer-dives";
import { requestLocale } from "@/i18n/request";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import { staffTranslator } from "@/i18n/staff-messages";
import type { StaffPageBodyProps } from "../../../_components/declare-staff-page";
import { ComputerDives } from "./ComputerDives";

const IMPORT_WORDS = ["computerDives"] as const;

/** One ledger, with the upload review above it; a computer record stays personal evidence. */
export async function ComputerDivesPageBody({
  surface: { db, session, shop },
  params: { shopSlug, personId },
}: StaffPageBodyProps<{ shopSlug: string; personId: string }>) {
  // Switched off on the Features page: back to the diver, no error.
  if (!shop.computerDivesEnabled) redirect(`/shop/${shopSlug}/divers/${personId}`);
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const history = await historyComputerDives(db, {
    shopId: session.user.shopId,
    personId,
    actorPersonId: session.user.personId,
  }).catch((error: unknown) => {
    if (error instanceof Error && error.message === "not_found") notFound();
    throw error;
  });
  return (
    <StaffPage width="reading">
      <ShopPageHeader title={t("computerDives.title")} eyebrow={history.personName} />
      <StaffIntlProvider locale={locale} timeZone={shop.timezone} namespaces={IMPORT_WORDS}>
        <ComputerDives
          shopSlug={shopSlug}
          personId={personId}
          personName={history.personName}
          history={history.dives}
          canExport={history.canExport}
        />
      </StaffIntlProvider>
    </StaffPage>
  );
}
