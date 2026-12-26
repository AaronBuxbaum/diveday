"use client";

import { useActionState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldActions, FieldGrid, FormStatus } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { lostItemRefusalText } from "./lost-item-refusals";

export type RecordLostItemState =
  | { status: "recorded"; id: string }
  | { status: "refused"; reason: string };

/**
 * Write down something found aboard (batch 4, J2), optionally at a seat. The
 * seats are this departure's own; the server checks the one picked is.
 */
export function LostItemForm({
  action,
  seats,
}: {
  action: (
    state: RecordLostItemState | undefined,
    formData: FormData,
  ) => Promise<RecordLostItemState>;
  seats: { bookingId: string; name: string }[];
}) {
  const t = useStaffTranslations();
  const [state, formAction] = useActionState(action, undefined);
  return (
    <FieldGrid
      as="form"
      action={formAction}
      columns={2}
      key={state?.status === "recorded" ? state.id : "form"}
      data-testid="lost-item-form"
    >
      <Field label={t("desk.lostFound.description")}>
        <input
          name="description"
          required
          maxLength={120}
          autoComplete="off"
          className={controlClass}
        />
      </Field>
      <Field label={t("desk.lostFound.seat")}>
        <Select name="bookingId" defaultValue="" className={controlClass}>
          <option value="">{t("desk.lostFound.noSeat")}</option>
          {seats.map((seat) => (
            <option key={seat.bookingId} value={seat.bookingId}>
              {seat.name}
            </option>
          ))}
        </Select>
      </Field>
      <FieldActions>
        <SubmitButton
          pendingLabel={t("words.busy.recording")}
          className={buttonClass({ variant: "secondary" })}
        >
          {t("desk.lostFound.submit")}
        </SubmitButton>
        {state?.status === "recorded" ? (
          <FormStatus tone="success">{t("desk.lostFound.recorded")}</FormStatus>
        ) : state?.status === "refused" ? (
          <FormStatus>{lostItemRefusalText(t, state.reason)}</FormStatus>
        ) : null}
      </FieldActions>
    </FieldGrid>
  );
}
