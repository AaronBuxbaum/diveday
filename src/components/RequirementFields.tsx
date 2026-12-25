import type { ReactNode } from "react";
import { ChoiceFieldset, ChoiceRow, controlClass, Field, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { REQUIRABLE_CERTIFICATION_LEVEL_KEYS } from "@/i18n/readiness-labels";
import type { StaffMessages, StaffTranslator } from "@/i18n/staff-messages";
import { DIVE_SPECIALTIES } from "@/lib/certifications/certification-options";
import type { Requirement } from "@/lib/waivers/requirement";

/** The specialty boxes' grid: two across on a phone, three from `sm`. */
const SPECIALTY_GRID = "grid grid-cols-2 gap-3 sm:grid-cols-3";

/**
 * The one form for a requirement (`Requirement`, src/lib/waivers/requirement.ts): the
 * least certification level, each specialty and nitrox. A dive site and a
 * departure both ask exactly this of a diver, so both render it here and both
 * submit the names `readRequirementForm` reads (`minimumCertificationLevel`,
 * repeated `specialty`, `requiresNitrox`).
 *
 * Only the level rungs a shop may demand appear (recreational).
 * `legend` captions the specialty boxes as one group; without it they start at
 * the section's own gap. `leading` stands in the level select's grid, ahead of
 * it (the departure form's waiver and payment boxes).
 */
export function RequirementFields({
  t,
  requirement,
  defaultLevel,
  labels,
  legend,
  legendClassName,
  leading,
}: {
  t: StaffTranslator;
  requirement: Requirement | null | undefined;
  /** The level preselected when there is no stored requirement. */
  defaultLevel: string;
  labels: Pick<
    StaffMessages["diveSites"]["form"],
    "minimumCertificationLabel" | "noLevelRequired" | "nitroxCheckbox"
  >;
  legend: string | undefined;
  legendClassName?: string;
  leading?: ReactNode;
}) {
  const level = requirement?.minimumCertificationLevel ?? defaultLevel;
  const levelField = (
    <FieldGrid columns={1}>
      <Field label={labels.minimumCertificationLabel}>
        <Select name="minimumCertificationLevel" defaultValue={level} className={controlClass}>
          <option value="">{labels.noLevelRequired}</option>
          {REQUIRABLE_CERTIFICATION_LEVEL_KEYS.map(([value, key]) => (
            <option key={value} value={value}>
              {t(key)}
            </option>
          ))}
        </Select>
      </Field>
    </FieldGrid>
  );
  const boxes = (
    <>
      {DIVE_SPECIALTIES.map((value) => (
        <ChoiceRow
          key={value}
          name="specialty"
          type="checkbox"
          value={value}
          defaultChecked={requirement?.requiredSpecialties.includes(value) ?? false}
          className="text-sm font-medium"
        >
          {t(`shared.readiness.specialties.${value}`)}
        </ChoiceRow>
      ))}
      <ChoiceRow
        name="requiresNitrox"
        type="checkbox"
        defaultChecked={requirement?.requiresNitrox ?? false}
        className="text-sm font-medium"
      >
        {labels.nitroxCheckbox}
      </ChoiceRow>
    </>
  );

  return (
    <>
      {leading ? (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 sm:items-end">
          {leading}
          {levelField}
        </div>
      ) : (
        levelField
      )}
      {legend ? (
        <ChoiceFieldset legend={legend} className={legendClassName} bodyClassName={SPECIALTY_GRID}>
          {boxes}
        </ChoiceFieldset>
      ) : (
        <div className={SPECIALTY_GRID}>{boxes}</div>
      )}
    </>
  );
}
