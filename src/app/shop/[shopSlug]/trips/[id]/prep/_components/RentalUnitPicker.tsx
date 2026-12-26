"use client";

import { useRef, useState, useTransition } from "react";
import { ErrorToast } from "@/components/Toast";
import { buttonClass } from "@/components/ui/button";
import { controlClass } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { keysOf } from "@/lib/platform/typed-record";
import type { AssignGearUnitResult } from "../actions";

/** One unit a diver could take, already filtered to what is free for the window. */
interface RentalUnitOption {
  id: string;
  label: string;
}

/**
 * One labelled band of the list — "Exactly what they asked for" and the rest — rendered as an
 * `<optgroup>`.
 */
export interface RentalUnitGroup {
  key: string;
  label: string;
  options: RentalUnitOption[];
}

const REFUSAL_KEYS = {
  unit_unavailable: "gear.prep.notice.unitUnavailable",
  unit_out_of_service: "gear.prep.notice.unitOutOfService",
  not_wanted: "gear.prep.notice.notWanted",
  already_holds_kind: "gear.prep.notice.alreadyHoldsKind",
  identity_held: "gear.prep.notice.identityHeld",
  needs_care: "gear.prep.notice.unitNeedsCare",
} as const;

/** Commits each pick immediately. */
export function RentalUnitPicker({
  id,
  tripId,
  bookingId,
  groups,
  defaultValue,
  assign,
  kindLabel,
}: {
  id: string;
  tripId: string;
  bookingId: string;
  /** The candidate units, already banded by size match. Worst case one band. */
  groups: RentalUnitGroup[];
  /** Preselected only for an exact size match; otherwise the placeholder. */
  defaultValue: string;
  assign: (input: {
    tripId: string;
    bookingId: string;
    gearItemId: string;
    assignAnyway?: boolean;
  }) => Promise<AssignGearUnitResult>;
  kindLabel: string;
}) {
  const [value, setValue] = useState(defaultValue);
  const [refusal, setRefusal] = useState<string | null>(null);
  // The life-support unit waiting on "Assign anyway", if one is.
  const [confirming, setConfirming] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();
  const previous = useRef(defaultValue);
  const t = useStaffTranslations();

  function pick(next: string, assignAnyway = false) {
    if (!next || next === previous.current) return;
    setValue(next);
    setRefusal(null);
    setConfirming(null);
    startTransition(async () => {
      const result = await assign(
        assignAnyway
          ? { tripId, bookingId, gearItemId: next, assignAnyway }
          : { tripId, bookingId, gearItemId: next },
      );
      if (result.ok) {
        previous.current = next;
        return;
      }
      // Back to what it held, so the row never claims a reservation the database refused.
      setValue(previous.current);
      // A hand-picked BCD, regulator or computer that needs care is asked
      // about rather than refused: the dock decides, in so many words
      if (result.reason === "needs_care_confirm") {
        setRefusal(t("gear.prep.notice.unitNeedsCare"));
        setConfirming(next);
        return;
      }
      const known = keysOf(REFUSAL_KEYS).find((candidate) => candidate === result.reason);
      const key = known ? REFUSAL_KEYS[known] : "gear.prep.notice.assignFailed";
      setRefusal(t(key, { kindLabel }));
    });
  }

  return (
    <>
      <Select
        id={id}
        value={value}
        disabled={isPending}
        onChange={(event) => pick(event.target.value)}
        // `aria-describedby` only while there is something to describe: a permanently-referenced
        // empty node is a screen reader announcing a blank after every pick.
        className={controlClass}
      >
        {value ? null : (
          <option value="" disabled>
            {t("gear.prep.pickUnit")}
          </option>
        )}
        {groups.map((group) => (
          <optgroup key={group.key} label={group.label}>
            {group.options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </optgroup>
        ))}
      </Select>
      {isPending ? (
        <p className="mt-1 text-xs text-muted" aria-live="polite">
          {t("gear.prep.assigning")}
        </p>
      ) : null}
      {refusal ? <ErrorToast message={refusal} tone="warning" /> : null}
      {confirming && !isPending ? (
        <TapButton
          onClick={() => pick(confirming, true)}
          className={buttonClass({ variant: "secondary", size: "sm", className: "mt-2" })}
        >
          {t("gear.prep.assignAnyway")}
        </TapButton>
      ) : null}
    </>
  );
}
