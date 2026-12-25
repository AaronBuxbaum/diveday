/**
 * One shop's full export (ADR 20260722-full-shop-export, ADR 20260806-export-operational-records), scoped by shopId,
 * archived rows included. `index.test.ts` forces every table into the export or the exclusion list; plain reads
 * are `EXPORT_TABLES` (`./tables`), files are `./shop-files` and `./diver-files`; `bundle.snapshot.test.ts` pins output.
 * Only `bookings.csv` and `buddy_teams.csv` owe a human-predictable order (H-20260916-tiebreaker-user-visible-list);
 * other files' `orderBy(createdAt, id)` is merely stable, hence exempt from `timeIdOrder`.
 */

import type { AppDb } from "@/db/client";
import { shopRehearsalIds } from "@/db/demo/rehearsals";
import { fieldGuideCardsIn } from "@/i18n/marine-life-labels";
import { withoutRehearsals } from "@/lib/demo/rehearsal-export";
import type { DiverExportBundleInput, ExportBundleInput } from "@/lib/records/export";
import { nowDate } from "@/lib/time/clock";
import { loadDiverExportContext } from "./diver-context";
import { DIVER_EXPORT_FILES } from "./diver-files";
import { loadShopExportContext } from "./shop-context";
import { SHOP_EXPORT_FILES } from "./shop-files";
import { buildExportTables } from "./tables";

export { type ExportFileCount, loadShopExportCounts } from "./counts";

/** Whose bundle to load: one shop's whole, or one diver's own inside it. */
type ExportBundleScope =
  | { kind: "shop"; shopId: string }
  | { kind: "diver"; shopId: string; personId: string };

/** The one bundle loader: reads the scope under one transaction through `readScoped`; null when the shop or diver is not found. */
function loadExportBundleInput(
  db: AppDb,
  scope: Extract<ExportBundleScope, { kind: "shop" }>,
): Promise<ExportBundleInput | null>;

function loadExportBundleInput(
  db: AppDb,
  scope: Extract<ExportBundleScope, { kind: "diver" }>,
): Promise<DiverExportBundleInput | null>;

function loadExportBundleInput(
  db: AppDb,
  scope: ExportBundleScope,
): Promise<ExportBundleInput | DiverExportBundleInput | null> {
  // Repeatable read: a booking committing mid-export must not appear without its person.
  return db.transaction(
    async (tx): Promise<ExportBundleInput | DiverExportBundleInput | null> => {
      if (scope.kind === "shop") {
        const context = await loadShopExportContext(tx, scope.shopId, fieldGuideCardsIn);
        if (!context) return null;
        return {
          ...bundleHeading(context.shop, context.photoUrls),
          // A rehearsal is practice, not the shop's record (ADR
          // 20261012-rehearsal-departures): left out of every file at once.
          tables: withoutRehearsals(
            buildExportTables(SHOP_EXPORT_FILES, context),
            await shopRehearsalIds(tx, scope.shopId),
          ),
          medicalAnswerPersonIds: [
            ...new Set(
              context.waiverRows.flatMap((row) => (row.medicalAnswers ? [row.personId] : [])),
            ),
          ].sort(),
        };
      }
      const context = await loadDiverExportContext(tx, scope.shopId, scope.personId);
      if (!context) return null;
      return {
        ...bundleHeading(context.shop, context.photoUrls),
        diverName: context.person.fullName,
        tables: withoutRehearsals(
          buildExportTables(DIVER_EXPORT_FILES, context),
          await shopRehearsalIds(tx, scope.shopId),
        ),
      };
    },
    { accessMode: "read only", isolationLevel: "repeatable read" },
  );
}

/** What both bundles say about the shop, and their photo list, deduped and sorted. */
function bundleHeading(
  shop: { name: string; slug: string; timezone: string },
  photoUrls: readonly string[],
) {
  return {
    shopName: shop.name,
    shopSlug: shop.slug,
    timezone: shop.timezone,
    photoUrls: [...new Set(photoUrls)].sort(),
  };
}

/** One shop's whole bundle — {@link loadExportBundleInput} with a shop scope. */
export function loadShopExportBundleInput(
  db: AppDb,
  shopId: string,
  _now: Date = nowDate(),
): Promise<ExportBundleInput | null> {
  return loadExportBundleInput(db, { kind: "shop", shopId });
}

/**
 * Everything this shop holds about one diver (ADR 20260824-diver-record-export): the same tables, never a second exporter.
 * Shared rows: a party's `party_lead_booking_id` is blanked; buddy teams hold only the diver's own member row; staff
 * actor names are included. Person columns left out say why in `src/db/schema/facts/` (`exportWhy`), enforced by
 * `diverOwnRows`. `booking_checkouts` is excluded (a party's email and totals); order descriptions are dropped as
 * staff free text. Medical answers ship (H-20261025-per-diver-record-export). Every read is scoped to shop and person,
 * except the staff `{ id, fullName }` name map.
 */
export function loadDiverExportBundleInput(
  db: AppDb,
  shopId: string,
  personId: string,
  _now: Date = nowDate(),
): Promise<DiverExportBundleInput | null> {
  return loadExportBundleInput(db, { kind: "diver", shopId, personId });
}

/** The backups page's page depth, so that page reads through this one module. */
export { PAGE_SIZE } from "@/db/platform/paging";
