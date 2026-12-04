import { SectionCard } from "@/components/ui/card";
import {
  DIVE_SITE_CREATURE_IMPORT_COLUMNS,
  DIVE_SITE_IMPORT_COLUMNS,
} from "@/features/sites/dive-sites";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { ExistingImportReview } from "./ExistingImportReview";
import { existingImportCopy } from "./existing-import-copy";

/**
 * Import's "Dive sites" tab: **the other half of `dive_sites.csv`** (issue
 * #1771). The bundle carried the shop's whole library and nothing could read
 * one back. No template to download, unlike the other two tabs: those read a
 * competitor's file and a template is how a shop knows what to put in it,
 * while the only file this accepts is one DiveDay wrote.
 */
export function DiveSiteImportPanel({ t }: { t: StaffTranslator }) {
  return (
    <>
      <SectionCard padding="lg">
        <p className="text-sm text-muted">{t("diveSites.import.description")}</p>
        <p className="mt-3 text-sm text-muted">{t("diveSites.import.help")}</p>
        <p className="mt-3 text-sm text-muted">{t("diveSites.import.notRestored")}</p>
        <ExistingImportReview
          kind="sites"
          columns={{
            sites: DIVE_SITE_IMPORT_COLUMNS,
            creatures: DIVE_SITE_CREATURE_IMPORT_COLUMNS,
          }}
          copy={existingImportCopy(t, "sites")}
        />
      </SectionCard>
    </>
  );
}
