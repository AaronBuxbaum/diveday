"use client";

import { useState } from "react";
import { ChoiceFieldset, ChoiceRow } from "@/components/ui/form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { BLOWOUT_MAX_OFFERS } from "@/lib/trips/blowout";

export type NonBoatPickerOption = { id: string; title: string; when: string; kind: string };

/** Nothing is selected by default. These are preference links, never a reservation. */
export function NonBoatAlternativesPicker({
  options,
}: {
  options: readonly NonBoatPickerOption[];
}) {
  const [selected, setSelected] = useState<readonly string[]>([]);
  const t = useStaffTranslations();
  if (!options.length) return null;
  return (
    <details className="mb-5">
      <summary className="flex min-h-11 cursor-pointer items-center text-base font-medium text-primary">
        {t("blowout.alternatives.title")}
      </summary>
      <p className="mt-2 text-sm text-muted">{t("blowout.alternatives.help")}</p>
      <ChoiceFieldset
        legend={t("blowout.alternatives.legend")}
        className="mt-3"
        bodyClassName="mt-2 divide-y divide-border"
      >
        {options.map((option) => (
          <ChoiceRow
            key={option.id}
            type="checkbox"
            name="alternativeTripId"
            value={option.id}
            checked={selected.includes(option.id)}
            disabled={selected.length >= BLOWOUT_MAX_OFFERS && !selected.includes(option.id)}
            onChange={(event) =>
              setSelected(
                event.currentTarget.checked
                  ? [...selected, option.id]
                  : selected.filter((id) => id !== option.id),
              )
            }
          >
            <span className="block font-medium">{option.title}</span>
            <span className="block text-sm text-muted">
              {option.kind} · {option.when}
            </span>
          </ChoiceRow>
        ))}
      </ChoiceFieldset>
      {selected.length >= BLOWOUT_MAX_OFFERS ? (
        <p className="mt-2 text-sm text-muted">{t("blowout.alternatives.limit")}</p>
      ) : null}
    </details>
  );
}
