import type { AppTransaction } from "@/db/client";
import { splitCardsByKind } from "@/lib/certifications/card-ledger";
import { type DiverExportScope, readScoped, type ShopExportScope } from "./scoped-read";

export async function loadCardExportRows(
  tx: AppTransaction,
  scope: ShopExportScope | DiverExportScope,
) {
  // One read of every kind: `cards.csv` writes them all, and the
  // rollups below sort them by kind.
  const cardRows = await readScoped(tx, "cards", scope);
  const juniorReviewRows = await readScoped(tx, "certificationJuniorReviews", scope);
  return { cardRows, juniorReviewRows, ...splitCardsByKind(cardRows) };
}

/** Personal instrument evidence shares the bundle's exact shop or subject scope. */
export async function readPersonalInstrumentHistory(
  tx: AppTransaction,
  scope: ShopExportScope | DiverExportScope,
) {
  return {
    priorVisitRows: await readScoped(tx, "priorVisits", scope),
    tripCreditRows: await readScoped(tx, "tripCreditEntries", scope),
    courseSessionProgressRows: await readScoped(tx, "courseSessionProgress", scope),
    computerImportBatchesRows: await readScoped(tx, "computerImportBatches", scope),
    computerDivesRows: await readScoped(tx, "computerDives", scope),
    computerDiveProfilesRows: await readScoped(tx, "computerDiveProfiles", scope),
  };
}
