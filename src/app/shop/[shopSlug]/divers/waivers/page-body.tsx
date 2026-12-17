import Link from "next/link";
import { StaffPage } from "@/app/shop/[shopSlug]/_components/StaffPage";
import { ShopPageHeader } from "@/components/ShopPageHeader";
import { buttonClass } from "@/components/ui/button";
import { getSignedRecordsPage, signedRecordViewParam } from "@/features/waivers/waivers-page";
import { requestLocale } from "@/i18n/request";
import { staffTranslator } from "@/i18n/staff-messages";
import { shopPath } from "@/lib/platform/staff-notices";
import { uuidParam } from "@/lib/platform/uuid";
import type { StaffPageBodyProps } from "../../_components/declare-staff-page";
import { SignedRecordsSection } from "./_components/SignedRecordsSection";

/**
 * **Who has signed: the signed records, read in Divers**.
 * Writing the release and the course forms is setup and lives in Settings
 * (`settings/waivers/page.tsx`); this page is only the evidence trail, found by
 * a diver's name, email or phone, or by the two views a reviewer goes looking
 * for.
 *
 * Security-sensitive: staff read access to signed, medical-adjacent records,
 * behind `canPerson(…, "manageWaiverTemplates")`, scoped to the shop the *session*
 * resolved. A `record` id copied from another shop resolves to nothing, and a
 * malformed one is simply no pin (`waiver_records.id` is a `uuid` column).
 */
export async function SignedWaiversPageBody({
  surface: { db, shop },
  params: { shopSlug },
  searchParams: { page, record: recordParam, q, view: viewParam },
}: StaffPageBodyProps<
  { shopSlug: string },
  { page?: string; record?: string; q?: string; view?: string }
>) {
  const query = q?.trim() ?? "";
  const view = signedRecordViewParam(viewParam);
  const record = uuidParam(recordParam);
  const locale = await requestLocale(shop.defaultLocale);
  const t = staffTranslator(locale);
  const { highlighted, auditPage } = await getSignedRecordsPage(db, shop.id, {
    record,
    page: Number.parseInt(page ?? "", 10),
    query,
    view,
  });

  return (
    <StaffPage width="full">
      <ShopPageHeader
        eyebrow={t("shared.shopSections.divers")}
        title={t("waiversStaff.signedTitle")}
        actions={
          <Link
            href={shopPath(shopSlug, "settings", "waivers")}
            className={buttonClass({ variant: "secondary" })}
          >
            {t("waiversStaff.editReleaseLink")}
          </Link>
        }
      />
      <SignedRecordsSection
        auditPage={auditPage}
        pinned={highlighted}
        query={query}
        view={view}
        record={record}
        shopSlug={shopSlug}
        locale={locale}
        timezone={shop.timezone}
        t={t}
      />
    </StaffPage>
  );
}
