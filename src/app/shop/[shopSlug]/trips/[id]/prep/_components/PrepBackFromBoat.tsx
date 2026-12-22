import { SECTION_TITLE_CLASS } from "@/components/ui/typography";
import type { TripUnitToCheckIn } from "@/db/gear/gear";
import { gearItemKindLabel } from "@/i18n/gear-labels";
import { StaffIntlProvider } from "@/i18n/StaffIntlProvider";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { pullStartsTicked } from "@/lib/gear/gear";
import { scopedId } from "@/lib/trips/element-id";
import { returnTripGearUnitAction } from "../actions";
import { GearReturnPane } from "./GearReturnPane";

const BACK_WORDS = [
  "gear.prep.backUnit",
  "gear.prep.backProblem",
  "gear.prep.backNoteLabel",
  "gear.prep.backNotePlaceholder",
  "gear.prep.returnCancelConcern",
  "gear.prep.returnPullToBench",
  "gear.prep.returnAllGood",
  "gear.prep.returnFitAdjusted",
  "gear.prep.returnServiceConcern",
  "gear.prep.returnNoteLabel",
  "gear.prep.returnNotePlaceholder",
] as const;

/** Close returns per unit; reported concerns are recorded against that unit for service. Omitted from paper. */
export function PrepBackFromBoat({
  units,
  tripId,
  t,
  locale,
  timeZone,
  idPrefix,
}: {
  units: readonly TripUnitToCheckIn[];
  tripId: string;
  t: StaffTranslator;
  locale: string;
  timeZone: string;
  idPrefix: string | undefined;
}) {
  if (units.length === 0) return null;
  const headingId = scopedId(idPrefix, "back-from-boat-heading");
  return (
    <StaffIntlProvider locale={locale} timeZone={timeZone} namespaces={BACK_WORDS}>
      <section aria-labelledby={headingId}>
        <h2 id={headingId} className={SECTION_TITLE_CLASS}>
          {t("gear.prep.backHeading")}
        </h2>
        <p className="mt-1 text-sm text-muted">
          {t("gear.prep.backCount", { count: units.length })}
        </p>
        <ul className="mt-3 divide-y divide-border border-y border-border">
          {units.map((unit) => (
            <li key={unit.reservationId} className="py-3">
              <p className="flex flex-wrap items-baseline gap-x-3">
                <span className="font-mono font-medium">{unit.label}</span>
                <span className="text-sm text-muted">
                  {unit.size
                    ? t("gear.prep.kindWithSize", {
                        kindLabel: gearItemKindLabel(t, unit.kind),
                        size: unit.size,
                      })
                    : gearItemKindLabel(t, unit.kind)}
                </span>
                <span className="text-sm">{unit.personName}</span>
              </p>
              <GearReturnPane
                fields={{ tripId, reservationId: unit.reservationId }}
                action={returnTripGearUnitAction}
                returning="unit"
                bench={{
                  units: [
                    {
                      id: unit.gearItemId,
                      label: unit.label,
                      defaultChecked: pullStartsTicked(unit.kind),
                    },
                  ],
                }}
              />
            </li>
          ))}
        </ul>
      </section>
    </StaffIntlProvider>
  );
}
