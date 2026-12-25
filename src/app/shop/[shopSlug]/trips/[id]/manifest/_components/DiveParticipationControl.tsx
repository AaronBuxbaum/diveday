"use client";

import { useOptimistic, useState, useTransition } from "react";
import { ErrorToast } from "@/components/Toast";
import { LabelledGroup } from "@/components/ui/LabelledGroup";
import { segmentClass, segmentedTrackClass } from "@/components/ui/segmented";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { DiveParticipation } from "@/lib/after-the-dive/dive-participation";

/** Posts the seat (`bookingId`) and its note (`participation`). */
export type DiveParticipationAction = (formData: FormData) => Promise<{ ok: boolean }>;

/** **Dived or sat out, for the dive this count follows**: two toggles on the person sheet. */
export function DiveParticipationControl({
  bookingId,
  participation,
  action,
  diveNumber,
}: {
  bookingId: string;
  participation: DiveParticipation;
  action: DiveParticipationAction;
  /** The dive this count follows, which names the group. */
  diveNumber: number;
}) {
  const t = useStaffTranslations();
  const label = t("manifest.participation.label", { number: diveNumber });
  const [shown, setShown] = useOptimistic(participation);
  const [pending, startTransition] = useTransition();
  const [failures, setFailures] = useState(0);
  const choose = (pressed: DiveParticipation) => {
    const next: DiveParticipation = shown === pressed ? "unknown" : pressed;
    startTransition(async () => {
      setShown(next);
      const form = new FormData();
      form.set("bookingId", bookingId);
      form.set("participation", next);
      const result = await action(form).catch(() => ({ ok: false }));
      if (!result.ok) setFailures((count) => count + 1);
    });
  };
  const options: ReadonlyArray<{ value: Exclude<DiveParticipation, "unknown">; label: string }> = [
    { value: "dived", label: t("manifest.participation.dived") },
    { value: "sat_out", label: t("manifest.participation.satOut") },
  ];
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <span className="text-base font-semibold">{label}</span>
      <LabelledGroup aria-label={label} className={`w-fit ${segmentedTrackClass}`}>
        {options.map((option) => (
          <TapButton
            key={option.value}
            aria-pressed={shown === option.value}
            aria-busy={pending || undefined}
            disabled={pending}
            onClick={() => choose(option.value)}
            className={`inline-flex min-h-11 min-w-11 items-center justify-center px-3 text-sm transition-colors focus-visible:focus-ring ${segmentClass(
              { selected: shown === option.value },
            )}`}
          >
            {option.label}
          </TapButton>
        ))}
      </LabelledGroup>
      {failures > 0 ? (
        <ErrorToast key={failures} message={t("manifest.participation.error")} />
      ) : null}
    </div>
  );
}
