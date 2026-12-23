"use client";

import { useTranslations } from "next-intl";
import { ChoiceFieldset, ChoicePill } from "@/components/ui/form";
import type { GearSource } from "@/features/gear/gear-source";
import type { DiverMessageKey } from "@/i18n/messages";

const GEAR_SOURCES: readonly GearSource[] = ["own", "some", "everything"];

const GEAR_SOURCE_KEYS: Record<GearSource, DiverMessageKey> = {
  own: "rental.gearSource.own",
  some: "rental.gearSource.some",
  everything: "rental.gearSource.everything",
};

export function GearSourceChoice({
  value,
  onChange,
}: {
  value: GearSource;
  onChange: (source: GearSource) => void;
}) {
  const t = useTranslations();
  return (
    <ChoiceFieldset legend={t("rental.gearSourceLegend")}>
      <div className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-3">
        {GEAR_SOURCES.map((source) => (
          <ChoicePill
            key={source}
            type="radio"
            name="gearSource"
            value={source}
            checked={value === source}
            onChange={() => onChange(source)}
          >
            {t(GEAR_SOURCE_KEYS[source])}
          </ChoicePill>
        ))}
      </div>
    </ChoiceFieldset>
  );
}
