import { notFound } from "next/navigation";
import { getDisputeSheet, recordDisputeSheetOpened } from "@/features/money/dispute-sheet";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { PACKET_PAPER } from "@/lib/platform/print-sheets";
import { shopPath } from "@/lib/platform/staff-notices";
import type { StaffPageBodyProps } from "../../../../_components/declare-staff-page";
import { SheetDocument } from "../../../../print/_components/SheetDocument";
import { ShopSheet, sheetPrinted } from "../../../../print/_components/ShopSheet";
import { DisputeSheetPaper } from "./_components/DisputeSheetPaper";

/**
 * **A seat's dispute sheet**: the order, the release the diver
 * signed, the check-in and every roll-call result on one printable page, for
 * the owner who has to show a card network that the diver came and dived.
 *
 * Owner or manager only, through `requireShopSurface`'s live gate, so a refused
 * staffer lands back on the order with a reason rather than on a blank page.
 * What may appear is decided in `assembleDisputeSheet` (src/features/money/dispute-sheet/rules.ts)
 * and nowhere here: this page prints the sheet it is handed and reads nothing
 * else about the diver, so it cannot show a medical answer it never receives.
 *
 * One sheet of the shop's paper: what the owner reviews on screen
 * is what the card network receives, and the sheet holds no control.
 */
export async function DisputeSheetPageBody({
  surface: { db, shop, session },
  params: { shopSlug, id: orderId },
}: StaffPageBodyProps<{ shopSlug: string; id: string }>) {
  const timezone = shop.timezone ?? "UTC";
  const sheet = await getDisputeSheet(db, {
    shopId: shop.id,
    orderId,
    shopName: shop.name,
    timezone,
  });
  if (!sheet) notFound();
  await recordDisputeSheetOpened(db, {
    shopId: shop.id,
    orderId,
    actorPersonId: session.user.personId,
  });

  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);

  return (
    <SheetDocument
      backHref={shopPath(shopSlug, "orders", orderId)}
      paper={PACKET_PAPER}
      brandDisplayFont={shop.brandDisplayFont}
      backLabel={t("disputeSheet.back")}
      printLabel={t("print.sheet.door")}
      // The order's door says "Dispute sheet": the owner reads it before printing.
      autoPrint={false}
    >
      <ShopSheet
        paper={PACKET_PAPER}
        shop={shop}
        shopSlug={shopSlug}
        name={t("disputeSheet.title")}
        printed={sheetPrinted(t, sheet.generatedAt, locale, timezone, session.user.name)}
      >
        <DisputeSheetPaper sheet={sheet} t={t} locale={locale} timezone={timezone} />
      </ShopSheet>
    </SheetDocument>
  );
}
