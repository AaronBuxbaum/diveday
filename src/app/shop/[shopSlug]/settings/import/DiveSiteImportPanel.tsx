import { SectionCard } from "@/components/ui/card";
import {
  DIVE_SITE_CREATURE_IMPORT_COLUMNS,
  DIVE_SITE_IMPORT_COLUMNS,
} from "@/features/sites/dive-sites";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { ExistingImportReview } from "./ExistingImportReview";
import { existingImportCopy } from "./existing-import-copy";

/** Import's "Dive sites" tab: **the other half of `dive_sites.csv`**. */
export function DiveSiteImportPanel({ t }: { t: StaffTranslator }) {
  return (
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
  );
}
