"use client";

import { useState } from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import {
  controlClass,
  Field,
  FieldActions,
  FieldGrid,
  FormStatus,
  textareaClassFor,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { isOneOf } from "@/lib/platform/is-one-of";
import { CONSERVATION_KINDS, type ConservationKind } from "@/lib/sites/conservation";
import { useConservationActions } from "./ConservationActions";

export function ConservationForm({
  row,
}: {
  tripId: string;
  row?: {
    id: string;
    revision: number;
    kind: ConservationKind;
    quantity: number;
    location: string;
    note: string;
  };
}) {
  const { result, action } = useConservationActions();
  const t = useStaffTranslations();
  const state = result?.targetId === row?.id ? result : null;
  const [kind, setKind] = useState(row?.kind ?? "litter_kg");
  const [quantity, setQuantity] = useState(row ? String(row.quantity) : "");
  const [location, setLocation] = useState(row?.location ?? "");
  const [note, setNote] = useState(row?.note ?? "");
  const [answered, setAnswered] = useState(state);
  if (state !== answered) {
    setAnswered(state);
    if (state?.ok && !row) {
      setQuantity("");
      setLocation("");
      setNote("");
    }
  }
  return (
    <form action={action} onReset={(event) => event.preventDefault()} className="space-y-4">
      {row ? (
        <>
          <input type="hidden" name="id" value={row.id} />
          <input type="hidden" name="revision" value={row.revision} />
        </>
      ) : null}
      <FieldGrid columns={2}>
        <Field
          label={t("trips.conservation.kind")}
          hint={kind === "lionfish_count" ? t("trips.conservation.lionfishHint") : undefined}
        >
          <Select
            name="kind"
            value={kind}
            onChange={(event) => {
              const next = event.target.value;
              if (isOneOf(CONSERVATION_KINDS, next)) setKind(next);
            }}
            className={controlClass}
          >
            {CONSERVATION_KINDS.map((kindOption) => (
              <option key={kindOption} value={kindOption}>
                {t(`trips.conservation.kinds.${kindOption}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("trips.conservation.quantity")}>
          <input
            className={controlClass}
            name="quantity"
            type="number"
            step={kind === "litter_items" || kind === "lionfish_count" ? "1" : "0.01"}
            min={kind === "litter_items" || kind === "lionfish_count" ? "1" : "0.01"}
            max="100000"
            required
            value={quantity}
            onChange={(event) => setQuantity(event.target.value)}
          />
        </Field>
        <Field label={t("trips.conservation.location")} hint={t("trips.details.optionalHint")}>
          <input
            className={controlClass}
            name="location"
            maxLength={120}
            value={location}
            onChange={(event) => setLocation(event.target.value)}
          />
        </Field>
      </FieldGrid>
      <Field label={t("trips.conservation.note")} hint={t("trips.details.optionalHint")}>
        <textarea
          className={textareaClassFor(2)}
          rows={2}
          name="note"
          maxLength={500}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
      <FieldActions>
        <SubmitButton
          name="operation"
          value="record"
          pendingLabel={t("words.busy.saving")}
          className={buttonClass({ variant: row ? "secondary" : "primary" })}
        >
          {row ? t("trips.conservation.save") : t("trips.conservation.add")}
        </SubmitButton>
        {row ? (
          <SubmitButton
            name="operation"
            value="delete"
            formNoValidate
            pendingLabel={t("words.busy.saving")}
            className={buttonClass({ variant: "danger" })}
          >
            {t("trips.conservation.delete")}
          </SubmitButton>
        ) : null}
      </FieldActions>
      <FormStatus tone={state?.ok ? "success" : "danger"}>
        {state?.ok && !state.undo ? t("trips.conservation.saved") : null}
      </FormStatus>
    </form>
  );
}
