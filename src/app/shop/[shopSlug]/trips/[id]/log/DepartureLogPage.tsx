import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ScreenNotPrinted } from "@/components/paper/ScreenNotPrinted";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { buttonClass } from "@/components/ui/button";
import type { requireShopSurface } from "@/features/accounts/session";
import { getTripLogPage } from "@/features/safety/incident-export";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { PACKET_PAPER } from "@/lib/platform/print-sheets";
import { noticeUrl, shopPath } from "@/lib/platform/staff-notices";
import { formatEvidenceDateTimeTz } from "@/lib/time/format";
import { SheetDocument } from "../../../print/_components/SheetDocument";
import { sheetAttribution } from "../../../print/_components/ShopSheet";
import { DeparturePaperIdentity, formatPaperDateTime } from "../_components/DeparturePaperIdentity";
import { PacketSheet } from "../_components/packet/TripPacket";
import { CrewAwayWorkingLog } from "./_components/CrewAwayWorkingLog";
import { DepartureLogContents } from "./_components/DepartureLogContents";

/** Recorded departure evidence, shared by the staff screen and its printable sheet. */
export async function DepartureLogPage({
  params,
  print = false,
  context,
}: {
  params: Promise<{ shopSlug: string; id: string }>;
  print?: boolean;
  context: Awaited<ReturnType<typeof requireShopSurface>>;
}) {
  const { shopSlug, id: tripId } = await params;
  const { session, db, shop } = context;
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  // Checked against the database, not the JWT, so a demoted owner loses this immediately.
  const page = await getTripLogPage(db, {
    shopId: shop.id,
    tripId,
    personId: session.user.personId,
  });
  if (!page.allowed) redirect(noticeUrl(shopPath(shopSlug), "log-not-authorized"));
  const { doc } = page;
  if (!doc) notFound();

  const printed = `${sheetAttribution(t, formatPaperDateTime(new Date(doc.meta.generatedAt), locale, doc.meta.timezone), session.user.name)} · ${doc.meta.timezone}`;

  const dateTime = (isoString: string) =>
    formatEvidenceDateTimeTz(new Date(isoString), locale, doc.meta.timezone);
  const contents = (
    <DepartureLogContents
      doc={doc}
      crewPhotos={print ? [] : page.crewPhotos}
      reportHref={(reportId) => shopPath(shopSlug, "trips", tripId, "incidents", reportId)}
      awayWorkingLog={
        <CrewAwayWorkingLog db={db} shopId={shop.id} tripId={tripId} t={t} dateTime={dateTime} />
      }
      dateTime={dateTime}
      locale={locale}
      t={t}
    />
  );
  if (!print)
    return (
      <>
        <ScreenNotPrinted>{t("incidentExport.screenOnPaper")}</ScreenNotPrinted>
        <StaffPage width="full">
          <ShopPageHeader
            title={t("incidentExport.title")}
            actions={
              <Link
                href={shopPath(shopSlug, "trips", tripId, "log", "print")}
                className={buttonClass({ variant: "secondary" })}
              >
                {t("print.sheet.door")}
              </Link>
            }
          />
          <Link
            href={`${shopPath(shopSlug, "trips", tripId)}?phase=wrapped`}
            className={buttonClass({ variant: "link", flush: true })}
          >
            {t("trips.surfaces.trip")}
          </Link>
          {contents}
        </StaffPage>
      </>
    );
  return (
    <SheetDocument
      backHref={shopPath(shopSlug, "trips", tripId)}
      paper={PACKET_PAPER}
      brandDisplayFont={shop.brandDisplayFont}
      backLabel={t("trips.surfaces.trip")}
      printLabel={t("print.sheet.door")}
      autoPrint={false}
    >
      <DeparturePaperIdentity
        standaloneLog
        pageName={`departure-${tripId}-log`}
        identity={[
          doc.meta.shopName,
          doc.meta.tripTitle,
          `${formatPaperDateTime(new Date(doc.meta.tripStartsAt), locale, doc.meta.timezone)} · ${doc.meta.timezone}`,
          [doc.boatSafety?.boatName, t("incidentExport.title")].filter(Boolean).join(" · "),
        ]}
        printed={printed}
      >
        <PacketSheet
          shop={{ name: doc.meta.shopName, brandColor: shop.brandColor }}
          shopSlug={shopSlug}
          name={t("incidentExport.title")}
          printed={printed}
        >
          {contents}
        </PacketSheet>
      </DeparturePaperIdentity>
    </SheetDocument>
  );
}
