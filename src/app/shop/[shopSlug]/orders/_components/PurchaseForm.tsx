"use client";

import { useActionState, useReducer, useRef, useState } from "react";
import { buttonClass } from "@/components/ui/button";
import {
  ChoiceFieldset,
  ChoicePill,
  controlClass,
  Field,
  FieldGrid,
  FormStatus,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import type { OrderableCustomer } from "@/db/money/orders";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { MAX_LINE_ITEMS_PER_ORDER } from "@/lib/money/order-limits";
import { purchaseFormTotal } from "@/lib/money/purchase-lines";
import { formatMoneyCents } from "@/lib/time/format";
import { type PurchaseActionState, recordPurchaseAction } from "../purchase-actions";
import { CustomerPicker } from "./CustomerPicker";
import { PurchaseLineFields } from "./PurchaseLineFields";
import { neighbourOf, nextRowId, ONE_BLANK_ROW, purchaseRowsReducer } from "./purchase-rows";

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
  const [rows, changeRows] = useReducer(purchaseRowsReducer, ONE_BLANK_ROW);
  const inputs = useRef(new Map<number, HTMLInputElement>());
  const added = useRef<number | null>(null);
  const total = purchaseFormTotal(rows, currency);
  const due = intent === "due";
  return (
    <form
      action={action}
      onReset={(event) => event.preventDefault()}
      aria-label={t("orders.purchase.title")}
    >
      <input type="hidden" name="attemptId" value={attemptId} />
      <input type="hidden" name="currency" value={currency} />
      <input type="hidden" name="lineItemCount" value={rows.length} />
      <fieldset disabled={pending} className="space-y-6">
        {canCreateDue ? (
          <IntentChoice due={due} setIntent={setIntent} />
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
              {...{ row, index, currency, step }}
              change={(change) => changeRows({ type: "changed", id: row.id, change })}
              removable={rows.length > 1}
              descriptionRef={(node) => {
                if (!node) {
                  inputs.current.delete(row.id);
                  return;
                }
                inputs.current.set(row.id, node);
                if (added.current !== row.id) return;
                added.current = null;
                node.focus();
              }}
              remove={() => {
                const neighbour = neighbourOf(rows, row.id);
                if (neighbour) inputs.current.get(neighbour.id)?.focus();
                changeRows({ type: "removed", id: row.id });
              }}
            />
          ))}
        </ChoiceFieldset>
        {rows.length < MAX_LINE_ITEMS_PER_ORDER ? (
          <TapButton
            className={buttonClass({ variant: "secondary" })}
            onClick={() => {
              added.current = nextRowId(rows);
              changeRows({ type: "added" });
            }}
          >
            {t("orders.new.addItem")}
          </TapButton>
        ) : null}
        {due ? (
          <>
            <input type="hidden" name="collection" value="local_invoice" />
            <input type="hidden" name="tax" value="" />
            <input type="hidden" name="tip" value="" />
            <input type="hidden" name="receiptReference" value="" />
            <p className="text-sm text-muted">{t("orders.purchase.dueHelp")}</p>
          </>
        ) : null}
        <PaymentFields hidden={due} step={step} />
        <Field label={t("orders.new.noteLabel")} hint={t("orders.new.noteHint")}>
          <input name="description" type="text" maxLength={200} className={controlClass} />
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

function IntentChoice({
  due,
  setIntent,
}: {
  due: boolean;
  setIntent: (intent: "received" | "due") => void;
}) {
  const t = useStaffTranslations();
  return (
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
  );
}

function PaymentFields({ hidden, step }: { hidden: boolean; step: string }) {
  const t = useStaffTranslations();
  return (
    <ChoiceFieldset
      legend={t("orders.purchase.paymentHeading")}
      bodyClassName="mt-3 space-y-4"
      hidden={hidden}
      disabled={hidden}
    >
      <Field label={t("orders.purchase.method")}>
        <Select name="collection" className={controlClass}>
          {METHODS.map((value) => (
            <option key={value} value={value}>
              {t(`orders.collection.${value}`)}
            </option>
          ))}
        </Select>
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
          />
        </Field>
        <Field label={t("orders.purchase.reference")} hint={t("orders.new.noteHint")}>
          <input name="receiptReference" type="text" maxLength={100} className={controlClass} />
        </Field>
      </FieldGrid>
    </ChoiceFieldset>
  );
}
