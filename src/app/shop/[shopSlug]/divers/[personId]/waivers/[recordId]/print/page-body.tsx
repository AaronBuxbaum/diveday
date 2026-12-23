import { notFound } from "next/navigation";
import { getSignedWaiverPage } from "@/features/waivers/signed-waiver-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { PACKET_PAPER } from "@/lib/platform/print-sheets";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import type { StaffPageBodyProps } from "../../../../../_components/declare-staff-page";
import { SheetDocument } from "../../../../../print/_components/SheetDocument";
import { ShopSheet, sheetPrinted } from "../../../../../print/_components/ShopSheet";
import { SignedWaiverPaper } from "../_components/SignedWaiverPaper";

/**
 * **A signed release, printed**: one sheet of the shop's paper,
 * run to as many pages as the release takes, for a shop that hands an insurer
 * or a diver the release on paper. It reads what the record's screen reads
 * (`getSignedWaiverPage`), with the same walls, and its door said Print, so
 * the dialog opens on arrival.
 */
export async function SignedWaiverSheetPageBody({
  surface: { session, db, shop },
  params: { shopSlug, personId, recordId },
}: StaffPageBodyProps<{ shopSlug: string; personId: string; recordId: string }>) {
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const record = await getSignedWaiverPage(db, {
    shopId: shop.id,
    personId,
    recordId,
    readerPersonId: session.user.personId,
  });
  if (!record) notFound();
  return (
    <SheetDocument
      backHref={shopPath(shopSlug, "divers", personId, "waivers", recordId)}
      paper={PACKET_PAPER}
      brandDisplayFont={shop.brandDisplayFont}
      backLabel={t("waiversStaff.record.title")}
      printLabel={t("waiversStaff.record.print")}
    >
      <ShopSheet
        paper={PACKET_PAPER}
        shop={shop}
        shopSlug={shopSlug}
        name={t("waiversStaff.record.title")}
        printed={sheetPrinted(t, nowDate(), locale, shop.timezone, session.user.name)}
      >
        <SignedWaiverPaper record={record} locale={locale} timezone={shop.timezone} t={t} />
      </ShopSheet>
    </SheetDocument>
  );
}
