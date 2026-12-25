"use client";

import { useId, useState } from "react";
import { choiceClass, controlClass, DateField } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { staffParticipantTypeLabel } from "@/i18n/participant-labels";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { PARTICIPANT_TYPES } from "@/lib/bookings/participant-types";
import { partyMemberField } from "@/lib/bookings/seat-party-form";

/**
 * **What one walk-in is coming as, and whether they are under 18**: the first person and every
 * party row carry the same three answers.
 */
export function PersonExtras({
  row,
  typeField,
  dobMax,
}: {
  row: number;
  /** The form field "Coming as" posts under: the first person's own `participantType`, or the row's. */
  typeField: string;
  /** The latest plausible date of birth (`maxPlausibleBirthDate`). */
  dobMax: string;
}) {
  const t = useStaffTranslations();
  const [minor, setMinor] = useState(false);
  const dobId = useId();
  const typeId = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2 sm:items-end">
      <label htmlFor={typeId} className="grid gap-1 text-sm">
        <span className="font-medium">{t("participants.roster.typeLabel")}</span>
        <Select id={typeId} name={typeField} defaultValue="diver" className={controlClass}>
          {PARTICIPANT_TYPES.map((type) => (
            <option key={type} value={type}>
              {staffParticipantTypeLabel(t, type)}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input
          type="checkbox"
          name={partyMemberField(row, "minor")}
          value="true"
          onChange={(event) => setMinor(event.currentTarget.checked)}
          className={choiceClass}
        />
        <span>
          {t("divers.page.party.under18")}
          <span className="block text-xs text-muted">{t("divers.page.party.under18Hint")}</span>
        </span>
      </label>
      <div hidden={!minor} className="grid gap-1 text-sm sm:col-span-2">
        <label htmlFor={dobId} className="font-medium">
          {t("divers.page.party.dob")}
        </label>
        <span id={`${dobId}-hint`} className="text-xs text-muted">
          {t("divers.page.party.dobHint")}
        </span>
        <DateField
          id={dobId}
          aria-describedby={`${dobId}-hint`}
          name={partyMemberField(row, "dob")}
          max={dobMax}
        />
      </div>
    </div>
  );
}
