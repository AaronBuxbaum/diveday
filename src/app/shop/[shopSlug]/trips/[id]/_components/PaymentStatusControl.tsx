"use client";

import { useOptimistic, useState } from "react";
import { PriceField } from "@/components/PriceField";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import type { ForgivingCopy } from "@/components/ui/ForgivingInput";
import { ChoicePill, controlClass, Field, FieldGrid } from "@/components/ui/form";
import { fill } from "@/i18n/fill";
import { minorToMajor } from "@/lib/money/money";
import {
  handMarkOverPriceCents,
  isHandMarkStatus,
  MANUAL_PAYMENT_METHODS,
  type ManualPaymentMethodCode,
  type MarkRetry,
} from "@/lib/money/payment-marks";
import { paymentTransitionAllowed } from "@/lib/money/payment-transition";
import { formatMoneyCents } from "@/lib/time/format";

/**
 * Every value the column can hold — which is not the same as every value this
 * control may *set* (`isHandMarkStatus`). `partly_refunded` is here so a seat
 * that reached it through a recorded partial refund still shows its own word,
 * as a selected option that posts nothing.
 */
export type PaymentStatus =
  | "unpaid"
  | "deposit_paid"
  | "paid"
  | "partly_refunded"
  | "waived"
  | "refunded";

/** Every word this client component renders, resolved on the server — see the
 * note in src/i18n/staff-messages.ts. */
export type PaymentStatusControlCopy = {
  prefix: string;
  /**
   * The select's accessible name ("Payment status"). The visible prefix beside
   * it reads as a sentence with the current status, not as the select's label.
   */
  label: string;
  statuses: Record<PaymentStatus, string>;
  update: string;
  updating: string;
  /** The Paid mark's two questions (batch 6 item 1): how much, and how. */
  amountLabel: string;
  refundAmountLabel: string;
  refundHint: string;
  methodLabel: string;
  methods: Record<ManualPaymentMethodCode, string>;
  overPrice: string;
  forgiving: ForgivingCopy;
};

/** The statuses a hand mark attaches money to; picking one opens the Paid mark. */
const MONEY_STATUSES: readonly PaymentStatus[] = ["paid", "deposit_paid"];

/**
 * What the Paid mark opens holding: the seat's balance in the shop's currency,
 * so the usual fare is one tap. Left blank, the mark records no money, which
 * is a free seat by another name: `markPaymentAction` takes it only from
 * someone with the write-off right and asks anyone else for the amount.
 */
export type PaymentMarkDefaults = {
  paymentEntryId?: string | null;
  manualHeldCents?: number;
  amountCents: number | null;
  owedCents?: number | null;
  currency: string;
  locale: string;
  /** "Balance owed: $70" beside the amount, on a deposit-paid seat. */
  balanceHint?: string | null;
  /**
   * The seat was paid online or from a package. Its row points at the payment
   * a refund or a release reverses, and `markPaymentAction` refuses any hand
   * mark on it, so the picker offers nothing but the seat's own status.
   */
  handMarkRefused?: boolean;
  /**
   * The mark the server just refused: the status picked, the
   * amount typed and the method chosen, so the sheet reopens holding them
   * instead of empty. Absent on every other render.
   */
  retry?: MarkRetry | null;
};

/**
 * Payment status with a true optimistic path: picking a new status flips the
 * "Payment:" face instantly via useOptimistic, then reconciles when the server
 * action returns (which revalidates the real value). Payment is money state, not
 * safety state, and a wrong guess simply corrects on the server response — so
 * unlike boarding (never optimistic) the instant feedback is safe here.
 */
export function PaymentStatusControl({
  bookingId,
  status,
  action,
  sourceNote,
  refundNote,
  packageNote = null,
  allowedStatuses,
  mark,
  copy,
  summarizeStatus = true,
}: {
  bookingId: string;
  summarizeStatus?: boolean;
  status: PaymentStatus;
  /**
   * Which statuses this staffer may set. `waived` and `refunded` are decisions
   * *about* money rather than records of it, and `canRefund` gates that
   * write-off everywhere else, so they are absent for anyone else — hidden
   * rather than explained. The action refuses independently; a
   * missing option is not a gate.
   */
  allowedStatuses: readonly PaymentStatus[];
  action: (formData: FormData) => void;
  /** e.g. "Paid on Stripe" — shown after the status. */
  sourceNote: string | null;
  /** e.g. "Refund-eligible until …" — shown only while the status is (deposit) paid. */
  refundNote: string | null;
  /**
   * The diver holds unspent package dives this trip could take
   * (H-20260916-unconfirmed-identity-withhold-cost). Shown only while money is still to be taken: a
   * fare already
   * collected stands, so the line exists to be read before the cash.
   */
  packageNote?: string | null;
  mark: PaymentMarkDefaults;
  copy: PaymentStatusControlCopy;
}) {
  const [optimisticStatus, setOptimisticStatus] = useOptimistic(status);
  // The picked status, so the Paid mark opens the moment Paid is chosen rather
  // than after a round trip. Only a change *into* a money status asks: the
  // seat's own status re-submitted is a tap that changes nothing.
  const [picked, setPicked] = useState<PaymentStatus>(mark.retry?.status ?? status);
  const markCents = mark.retry?.amountCents ?? mark.amountCents;
  const [typedMajor, setTypedMajor] = useState(
    markCents === null ? "" : String(minorToMajor(markCents, mark.currency)),
  );
  const overPriceCents = handMarkOverPriceCents(typedMajor, mark.owedCents ?? null, mark.currency);
  const asksForMoney =
    MONEY_STATUSES.includes(picked) &&
    (picked !== status || (status === "deposit_paid" && !mark.handMarkRefused));
  const asksForExternalRefund =
    picked === "refunded" &&
    (mark.manualHeldCents ?? 0) > 0 &&
    allowedStatuses.includes("refunded");
  const showRefund =
    (optimisticStatus === "paid" || optimisticStatus === "deposit_paid") && refundNote;
  const showPackage =
    (optimisticStatus === "unpaid" || optimisticStatus === "deposit_paid") && packageNote;
  return (
    <form
      action={(formData) => {
        setOptimisticStatus((formData.get("status") as PaymentStatus) ?? status);
        return action(formData);
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <input type="hidden" name="bookingId" value={bookingId} />
      <input type="hidden" name="paymentEntryId" value={mark.paymentEntryId ?? ""} />
      {summarizeStatus || sourceNote || showRefund ? (
        <span className="text-sm text-muted">
          {summarizeStatus ? (
            <>
              {copy.prefix} {copy.statuses[optimisticStatus]}
            </>
          ) : null}
          {sourceNote ? <span className="text-muted"> · {sourceNote}</span> : null}
          {showRefund ? <span className="text-muted"> · {refundNote}</span> : null}
        </span>
      ) : null}
      {showPackage ? (
        <span className="basis-full text-sm" data-testid="payment-package-note">
          {packageNote}
        </span>
      ) : null}
      {/* Keep the picker and Update together; on narrow rows, wrap the group
          internally to avoid separating the button or causing page overflow. */}
      <span className="flex flex-wrap items-center gap-2">
        {/* `w-fit` overrides controlClass's `w-full` on the wrapper. Keep the
            shared 16px control type, padding, and visible focus border. */}
        <span className="w-fit">
          <select
            name={isHandMarkStatus(picked) ? "status" : undefined}
            aria-label={copy.label}
            value={picked}
            onChange={(event) => setPicked(event.target.value as PaymentStatus)}
            className={controlClass}
          >
            {/* The booking's current status is always among the options, even
                when this staffer could not have set it. Without that, a captain
                opening a booking an owner had waived would find the select
                showing the *first* option instead — and one tap of Update would
                silently move a free seat to unpaid. Order comes from the copy
                map, so the list reads the same for everyone who sees it. */}
            {(Object.keys(copy.statuses) as PaymentStatus[])
              .filter(
                (value) =>
                  value === status ||
                  (allowedStatuses.includes(value) &&
                    paymentTransitionAllowed(
                      { status, provider: null },
                      { status: value, takesNewMoney: MONEY_STATUSES.includes(value) },
                      "hand",
                    ) &&
                    (!mark.handMarkRefused ||
                      (value === "refunded" && (mark.manualHeldCents ?? 0) > 0))),
              )
              .map((value) => (
                <option key={value} value={value} disabled={!isHandMarkStatus(value)}>
                  {copy.statuses[value]}
                </option>
              ))}
          </select>
        </span>
        <SubmitButton
          pendingLabel={copy.updating}
          className={buttonClass({ variant: "secondary" })}
        >
          {copy.update}
        </SubmitButton>
      </span>
      {/* **The Paid mark** (batch 6 item 1): how much changed hands and how,
          so cash at the dock reaches Reports instead of a $0 paid row. It
          opens under the picker, before Update, on the pick itself. */}
      {asksForExternalRefund ? (
        <div className="basis-full" data-testid="external-refund-mark">
          <PriceField
            name="refundAmount"
            label={copy.refundAmountLabel}
            hint={copy.refundHint}
            cents={mark.manualHeldCents ?? 0}
            currency={mark.currency}
            locale={mark.locale}
            copy={copy.forgiving}
          />
        </div>
      ) : null}
      {asksForMoney ? (
        <FieldGrid columns={2} className="basis-full" data-testid="payment-mark">
          <PriceField
            name="amount"
            label={copy.amountLabel}
            hint={mark.balanceHint ?? undefined}
            cents={markCents}
            currency={mark.currency}
            locale={mark.locale}
            copy={copy.forgiving}
            onCanonicalChange={setTypedMajor}
          />
          <Field group label={copy.methodLabel} required>
            <div className="flex flex-wrap gap-2">
              {MANUAL_PAYMENT_METHODS.map((method) => (
                <ChoicePill
                  key={method}
                  type="radio"
                  size="field"
                  name="method"
                  value={method}
                  // No default: a method nobody picked would be recorded as
                  // how the money came in. The browser asks first, and the
                  // action asks again for a post without one.
                  required
                  defaultChecked={mark.retry?.method === method}
                >
                  {copy.methods[method]}
                </ChoicePill>
              ))}
            </div>
          </Field>
          {overPriceCents === null ? null : (
            <p className="text-sm text-warning-strong" data-testid="payment-over-price">
              {fill(copy.overPrice, {
                amount: formatMoneyCents(overPriceCents, mark.currency, mark.locale),
              })}
            </p>
          )}
        </FieldGrid>
      ) : null}
    </form>
  );
}
