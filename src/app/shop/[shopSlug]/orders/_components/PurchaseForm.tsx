"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import {
  ChoiceFieldset,
  ChoicePill,
  controlClass,
  Field,
  FieldGrid,
  FormStatus,
} from "@/components/ui/form";
import type { OrderableCustomer } from "@/db/money/orders";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_LINE_ITEMS_PER_ORDER } from "@/lib/money/order-limits";
import { purchaseFormTotal } from "@/lib/money/purchase-lines";
import { formatMoneyCents } from "@/lib/time/format";
import { type PurchaseActionState, recordPurchaseAction } from "../purchase-actions";
import { CustomerPicker } from "./CustomerPicker";
import { PurchaseLineFields } from "./PurchaseLineFields";
import type { PurchaseRow } from "./purchase-form-types";

export type PurchaseFormProps = {
  attemptId: string;
  currency: string;
  locale: string;
  step: string;
  /** The customer a link named (`?personId=`), chosen when the form opens. */
  customer: OrderableCustomer | null;
  canCreateDue: boolean;
};
const METHODS = ["cash", "card_machine", "bank_transfer", "other"] as const;
/** What the form sends with nobody chosen: a walk-in, for a received receipt only. */
const WALK_IN = "walk-in";

/** A due amount and an already-received receipt are distinct, with one preserved item draft. */
export function PurchaseForm({
  attemptId,
  currency,
  locale,
  step,
  customer,
  canCreateDue,
}: PurchaseFormProps) {
  const t = useStaffTranslations();
  const initialState: PurchaseActionState = { error: null };
  const [state, action, pending] = useActionState(recordPurchaseAction, initialState);
  const [intent, setIntent] = useState<"received" | "due">("received");
  const [payer, setPayer] = useState(customer?.id ?? WALK_IN);
  const [method, setMethod] = useState("cash");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [tax, setTax] = useState("");
  const [tip, setTip] = useState("");
  const [rows, setRows] = useState<PurchaseRow[]>([
    { id: 0, kind: "merchandise", description: "", quantity: "1", unitAmount: "" },
  ]);
  const [nextId, setNextId] = useState(1);
  const inputs = useRef(new Map<number, HTMLInputElement>());
  const [focusTarget, setFocusTarget] = useState<number | null>(null);
  useEffect(() => {
    if (focusTarget !== null) {
      inputs.current.get(focusTarget)?.focus();
      setFocusTarget(null);
    }
  }, [focusTarget]);
  const total = purchaseFormTotal(rows, currency);
  const change = (
    id: number,
    key: "kind" | "description" | "quantity" | "unitAmount",
    value: string,
  ) =>
    setRows((previous) => previous.map((row) => (row.id === id ? { ...row, [key]: value } : row)));
  const due = intent === "due";
  return (
    <form action={action} aria-label={t("orders.purchase.title")}>
      <input type="hidden" name="attemptId" value={attemptId} />
      <input type="hidden" name="currency" value={currency} />
      <input type="hidden" name="lineItemCount" value={rows.length} />
      <fieldset disabled={pending} className="space-y-6">
        {canCreateDue ? (
          <ChoiceFieldset
            legend={t("orders.purchase.entryType")}
            bodyClassName="mt-2 flex flex-wrap gap-2"
          >
            <ChoicePill
              type="radio"
              name="intent"
              value="received"
              checked={!due}
              onChange={() => setIntent("received")}
            >
              {t("orders.purchase.received")}
            </ChoicePill>
            <ChoicePill
              type="radio"
              name="intent"
              value="due"
              checked={due}
              onChange={() => setIntent("due")}
            >
              {t("orders.localDue.open")}
            </ChoicePill>
          </ChoiceFieldset>
        ) : (
          <input type="hidden" name="intent" value="received" />
        )}
        <CustomerPicker
          name="personId"
          initial={customer}
          emptyValue={WALK_IN}
          required={due}
          description={due && payer === WALK_IN ? t("orders.localDue.payerRequired") : undefined}
          onChange={setPayer}
          walkIn
        />
        <ChoiceFieldset legend={t("orders.purchase.itemsHeading")} bodyClassName="mt-3 space-y-4">
          {rows.map((row, index) => (
            <PurchaseLineFields
              key={row.id}
              {...{ row, index, currency, step, change }}
              removable={rows.length > 1}
              descriptionRef={(node) => {
                if (node) inputs.current.set(row.id, node);
                else inputs.current.delete(row.id);
              }}
              remove={() => {
                const remaining = rows.filter((entry) => entry.id !== row.id);
                setRows(remaining);
                const neighbour = remaining[Math.min(index, remaining.length - 1)];
                if (neighbour) setFocusTarget(neighbour.id);
              }}
            />
          ))}
        </ChoiceFieldset>
        {rows.length < MAX_LINE_ITEMS_PER_ORDER ? (
          <button
            type="button"
            className={buttonClass({ variant: "secondary" })}
            onClick={() => {
              setRows((previous) => [
                ...previous,
                { id: nextId, kind: "merchandise", description: "", quantity: "1", unitAmount: "" },
              ]);
              setFocusTarget(nextId);
              setNextId((id) => id + 1);
            }}
          >
            {t("orders.new.addItem")}
          </button>
        ) : null}
        {due ? (
          <>
            <input type="hidden" name="collection" value="local_invoice" />
            <input type="hidden" name="tax" value="" />
            <input type="hidden" name="tip" value="" />
            <input type="hidden" name="receiptReference" value="" />
            <p className="text-sm text-muted">{t("orders.purchase.dueHelp")}</p>
          </>
        ) : (
          <ChoiceFieldset
            legend={t("orders.purchase.paymentHeading")}
            bodyClassName="mt-3 space-y-4"
          >
            <Field label={t("orders.purchase.method")}>
              <select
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
              </select>
            </Field>
            <FieldGrid columns={2}>
              <Field
                label={t("orders.purchase.tax")}
                description={t("orders.purchase.taxHint")}
                hint={t("orders.new.noteHint")}
              >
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
              <Field label={t("orders.purchase.reference")} hint={t("orders.new.noteHint")}>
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
          </ChoiceFieldset>
        )}
        <Field label={t("orders.new.noteLabel")} hint={t("orders.new.noteHint")}>
          <input
            name="description"
            type="text"
            maxLength={200}
            className={controlClass}
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
        </Field>
        <p className="text-base font-medium">
          {due ? t("orders.localDue.gross") : t("orders.purchase.gross")}:{" "}
          <output className="tabular-nums">
            {total === null
              ? t("orders.purchase.totalInvalid")
              : formatMoneyCents(total, currency, locale)}
          </output>
        </p>
        {state.error ? <FormStatus tone="danger">{t("orders.purchase.invalid")}</FormStatus> : null}
        <button
          type="submit"
          disabled={pending || total === null || (due && (payer === "walk-in" || total === 0))}
          className={buttonClass()}
        >
          {pending
            ? t("words.busy.recording")
            : due
              ? t("orders.localDue.submit")
              : t("orders.purchase.submit")}
        </button>
      </fieldset>
    </form>
  );
}
