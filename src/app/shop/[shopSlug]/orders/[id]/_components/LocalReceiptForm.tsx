"use client";

import { useActionState, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldGrid, FormStatus } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { type LocalReceiptState, recordLocalReceiptAction } from "../../local-order-actions";

const METHODS = ["cash", "card_machine", "bank_transfer", "other"] as const;
export function LocalReceiptForm({
  orderId,
  attemptId,
  totalCents,
  currency,
  step,
}: {
  orderId: string;
  attemptId: string;
  totalCents: number;
  currency: string;
  step: string;
}) {
  const t = useStaffTranslations();
  const initialState: LocalReceiptState = { error: null };
  const [state, action, pending] = useActionState(recordLocalReceiptAction, initialState);
  const [method, setMethod] = useState("cash");
  const [tax, setTax] = useState("");
  const [tip, setTip] = useState("");
  const [reference, setReference] = useState("");
  return (
    <form action={action} className="mt-4">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="attemptId" value={attemptId} />
      <input type="hidden" name="expectedTotalCents" value={totalCents} />
      <input type="hidden" name="currency" value={currency} />
      <fieldset disabled={pending} className="space-y-4">
        <Field label={t("orders.localDue.method")}>
          <Select
            name="collection"
            className={controlClass}
            value={method}
            onChange={(event) => setMethod(event.target.value)}
          >
            {METHODS.map((value) => (
              <option key={value} value={value}>
                {t(`orders.collection.${value}`)}
              </option>
            ))}
          </Select>
        </Field>
        <p className="text-sm text-muted">{t("orders.localDue.taxHint")}</p>
        <FieldGrid columns={2}>
          <Field label={t("orders.purchase.tax")} hint={t("orders.new.noteHint")}>
            <input
              name="tax"
              type="number"
              inputMode="decimal"
              min={0}
              step={step}
              className={controlClass}
              value={tax}
              onChange={(event) => setTax(event.target.value)}
            />
          </Field>
          <Field label={t("orders.purchase.tip")} hint={t("orders.new.noteHint")}>
            <input
              name="tip"
              type="number"
              inputMode="decimal"
              min={0}
              step={step}
              className={controlClass}
              value={tip}
              onChange={(event) => setTip(event.target.value)}
            />
          </Field>
          <Field label={t("orders.localDue.reference")} hint={t("orders.new.noteHint")}>
            <input
              name="receiptReference"
              type="text"
              maxLength={100}
              className={controlClass}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
            />
          </Field>
        </FieldGrid>
        {state.error ? <FormStatus tone="danger">{t("orders.localDue.invalid")}</FormStatus> : null}
        <button type="submit" disabled={pending} className={buttonClass()}>
          {pending ? t("words.busy.recording") : t("orders.localDue.record")}
        </button>
      </fieldset>
    </form>
  );
}
