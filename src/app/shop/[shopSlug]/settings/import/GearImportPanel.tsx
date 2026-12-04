import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import { GEAR_IMPORT_ALIASES, GEAR_IMPORT_COLUMNS } from "@/features/gear/gear-import";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { ExistingImportReview } from "./ExistingImportReview";
import { existingImportCopy } from "./existing-import-copy";

/**
 * Import's "Gear history" tab: bulk CSV import for the fleet and its dated
 * service records. It had a Settings page of its own beside the contacts
 * importer until the three importers became one page with a tab each (Aaron,
 * 2026-10-03). Gated owner/manager by the page, and again in the action.
 */
export function GearImportPanel({ t }: { t: StaffTranslator }) {
  return (
    <>
      <SectionCard padding="lg">
        <p className="text-sm text-muted">{t("gear.import.help")}</p>
        <a
          className={buttonClass({ variant: "secondary", className: "mt-4" })}
          href="/diveday-gear-service-import-template.csv"
          download
        >
          {t("gear.import.downloadTemplate")}
        </a>
        <ExistingImportReview
          kind="gear"
          columns={{ gear: GEAR_IMPORT_COLUMNS }}
          aliases={GEAR_IMPORT_ALIASES}
          copy={existingImportCopy(t, "gear")}
        />
      </SectionCard>
    </>
  );
}
