import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PaperSheet, SheetMark } from "@/components/paper/PaperSheet";
import { requireShopSurface } from "@/features/accounts/session";
import { boatTagPath, boatTagToken } from "@/features/crew-and-boats/boat-tag";
import { canPersonManageBoats, getBoatsPage } from "@/features/crew-and-boats/boats-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { authSecret } from "@/lib/accounts/auth-secret";
import { publicAppUrl } from "@/lib/messages/notifications";
import { COUNTER_CARD_PAPER } from "@/lib/platform/print-sheets";
import { shopPath } from "@/lib/platform/staff-notices";
import { nowDate } from "@/lib/time/clock";
import { formatDateWithYear } from "@/lib/time/format";
import { SheetCode } from "../_components/SheetCode";
import { SheetDocument } from "../_components/SheetDocument";
import { sheetAttribution } from "../_components/ShopSheet";

export const instant = true;

export const metadata: Metadata = {
  title: "Boat tags — DiveDay",
  robots: { index: false, follow: false },
};

/**
 * **The boat tags, on paper** (glossary, "Boat tag"): one sheet per hull, its
 * name, a code and the same link to write to an NFC sticker. The link opens
 * nothing without a crew session in this shop, so a sticker in public view
 * hands a stranger a sign-in page.
 */
export default async function BoatTagsSheetPage({
  params,
}: {
  params: Promise<{ shopSlug: string }>;
}) {
  const { shopSlug } = await params;
  const { db, shop, session } = await requireShopSurface(shopSlug, {
    allow: canPersonManageBoats,
    refusal: { notice: "settings-not-authorized" },
  });
  if (!shop.hasBoatDiving) notFound();
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const { boats } = await getBoatsPage(db, shop.id);
  const origin = publicAppUrl() ?? "";
  const printedOn = formatDateWithYear(nowDate(), locale, shop.timezone);

  return (
    <SheetDocument
      backHref={shopPath(shopSlug, "boats")}
      paper={COUNTER_CARD_PAPER}
      brandDisplayFont={shop.brandDisplayFont}
      backLabel={t("boats.heading")}
      printLabel={t("print.sheet.door")}
      autoPrint={boats.length > 0}
    >
      {boats.length === 0 ? (
        <p className="text-sm text-muted">{t("dock.tagsNone")}</p>
      ) : (
        boats.map((boat) => {
          const url = `${origin}${boatTagPath(boatTagToken(boat.id, authSecret))}`;
          return (
            <PaperSheet
              key={boat.id}
              paper={COUNTER_CARD_PAPER}
              band={
                <>
                  <SheetMark name={shop.name} size="sm" />
                  <span className="font-brand-display text-xs font-bold">{shop.name}</span>
                </>
              }
              foldLeft={sheetAttribution(t, printedOn, session.user.name)}
              foldRight={t("dock.tagsSheetTitle")}
            >
              <h1 className="font-brand-display text-3xl leading-tight font-extrabold">
                {boat.name}
              </h1>
              <p className="paper-sheet-muted mt-1 text-sm leading-snug">{t("dock.tagHeading")}</p>
              {/* The code's quiet zone overhangs its box (`SheetCode`): `mt-10` keeps it off the words. */}
              <div className="mt-10 flex justify-center">
                <SheetCode value={url} label={boat.name} size={52} />
              </div>
              <p className="paper-sheet-muted mt-10 text-[9px] leading-snug">{t("dock.tagNfc")}</p>
              <p className="mt-0.5 font-mono text-[8px] leading-snug break-all">{url}</p>
            </PaperSheet>
          );
        })
      )}
    </SheetDocument>
  );
}
