import type { AppDb } from "@/db/client";
import { loadShopExportBundleInput } from "@/db/export";
import { buildCsv } from "@/lib/records/export";

/** One file of the shop's bundle, exactly as the export would hand it over. */
export async function exportedCsv(db: AppDb, shopId: string, file: string): Promise<string> {
  const bundle = await loadShopExportBundleInput(db, shopId);
  if (!bundle) throw new Error("expected an export bundle for the seeded shop");
  const table = bundle.tables.find((candidate) => candidate.file === file);
  if (!table) throw new Error(`expected ${file} in the bundle`);
  return buildCsv([...table.header], table.rows);
}

/** The shop's own `dive_sites.csv`, exactly as the bundle would hand it over. */
export async function exportedDiveSitesCsv(db: AppDb, shopId: string): Promise<string> {
  return exportedCsv(db, shopId, "dive_sites.csv");
}
