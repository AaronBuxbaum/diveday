"use client";

import {
  type Dispatch,
  type ReactNode,
  type RefObject,
  useCallback,
  useId,
  useReducer,
  useRef,
  useState,
} from "react";
import { SubmitButton } from "@/components/SubmitButton";
import { buttonClass } from "@/components/ui/button";
import { SectionCard } from "@/components/ui/card";
import {
  ChoiceFieldset,
  ChoicePill,
  ChoiceRow,
  controlClass,
  Field,
  FormStatus,
  StickyFormActions,
} from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { FIGURE_INLINE_CLASS } from "@/components/ui/typography";
import { useKeptForm } from "@/components/use-kept-form";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { isEnrichedFill, isOneCoreSet, o2CleanWarnsForFill } from "@/lib/gear/counter-rentals";
import type { GearItemKind } from "@/lib/gear/gear";
import type { NitroxFillMethod } from "@/lib/gear/nitrox-fill";
import { currencySymbol, majorToMinor } from "@/lib/money/money";
import { formatMoneyCents } from "@/lib/time/format";
import {
  CART_CONFIRMED_FIELD,
  CART_FILLS_FIELD,
  CART_PAYMENT_FIELD,
  CART_PRICE_FIELD_PREFIX,
  CART_SET_PRICE_FIELD,
  CART_UNITS_FIELD,
  CONFIRM_FIELD_PREFIX,
  FILL_FIELD_PREFIX,
  PAYMENT_FIELD,
  PRICE_FIELD_PREFIX,
  RENTAL_UNITS_MAX,
  type RentalPayment,
  SET_PRICE_FIELD,
  UNIT_FIELD,
} from "../rental-form";
import { CounterRentalPicker } from "./CounterRentalPicker";
import { counterRentalRowError } from "./counter-rental-row-error";
import { readKeptCart } from "./kept-cart";
import { emptyCart, rentalCartReducer } from "./rental-cart";

export type PickerUnit = {
  id: string;
  kind: GearItemKind;
  label: string;
  size: string | null;
  /** Service words already in the staffer's language (overdue, concern, due soon). */
  care: string[];
  /** Why this unit cannot go to this person, worded; null when it can. */
  blocked: string | null;
  /** A flagged soft-goods unit: lent only with its own "lend anyway" tick. */
  confirmLabel: string | null;
  /** The price box's opening figure in major units, "" when the kind is unpriced. */
  price: string;
  priceAria: string;
  removeAria: string;
  /** A tank's fill menu label; null for every other kind, which takes no fill. */
  fillAria: string | null;
  /**
   * Said under a tank once its gas is EANx, when it has no current O2-clean record; null otherwise.
   */
  o2CleanWarning: string | null;
};

export type FillOption = { value: string; label: string };

export type PaymentChoice = { value: RentalPayment; label: string; hint?: string };

/**
 * A price box a fixed 7rem wide beside its unit's name: the shared control without its `w-full`,
 * which would otherwise win over the width and squeeze the name to one letter a line on a phone.
 */
const PRICE_BOX_CLASS = `${controlClass.replace("w-full", "")} w-28 shrink-0 text-end tabular-nums`;

/** A typed price as minor units; blank or unreadable counts as nothing. */
function centsOf(raw: string, currency: string): number {
  const major = Number(raw);
  return raw.trim() !== "" && Number.isFinite(major) && major >= 0
    ? majorToMinor(major, currency)
    : 0;
}

/** What the page hands Rent out's cart. */
type CounterRentalCartProps = {
  groups: { kind: GearItemKind; kindLabel: string; units: PickerUnit[] }[];
  coreKinds: GearItemKind[];
  /** The set price for these days, in major units, or null when the shop has none. */
  setPrice: string | null;
  days: number;
  currency: string;
  locale: string;
  step: string;
  fillOptions: FillOption[];
  payments: PaymentChoice[];
  /** A line under the payment choices: why an invoice is not one of them, when it is not. */
  paymentNote: ReactNode;
  invoiceExtras: ReactNode;
  notice: ReactNode;
  /** How the shop fills nitrox: where the O2-clean warning starts. */
  nitroxFillMethod: NitroxFillMethod;
  /** Advisory result from the same card predicate used at submit. */
  canUseNitrox: boolean;
  refusal?: { code: string; unitId: string | null; message: string } | null;
  /**
   * The page came back with this form's refusal: put back the picks, prices and payment this tab
   * just submitted, so the staffer swaps the one unit that was refused rather than building the
   * bill again.
   */
  restoreKept?: string | null;
};

/** **Rent out's gear, bill and payment**, as one client island inside the page's form. */
export function CounterRentalCart(props: CounterRentalCartProps) {
  const { groups, coreKinds, setPrice, currency, locale, fillOptions } = props;
  const { payments, paymentNote, invoiceExtras, notice, canUseNitrox, restoreKept = null } = props;
  const t = useStaffTranslations();
  const billId = useId();
  const reviewRef = useRef<HTMLDivElement>(null);
  const [invoiceAddressInvalid, setInvoiceAddressInvalid] = useState(false);
  const keptAnchor = useRef<HTMLInputElement>(null);
  const [cart, changeCart] = useReducer(rentalCartReducer, setPrice, emptyCart);
  const { ids: pickedIds, payment } = cart;

  const byId = new Map(groups.flatMap((group) => group.units.map((unit) => [unit.id, unit])));

  const restore = () => {
    if (!restoreKept) return;
    const kept = readKeptCart(restoreKept, (id) => byId.has(id));
    if (!kept) return;
    const fillValues = fillOptions.map((option) => option.value);
    changeCart({ type: "restored", kept, fillValues });
  };
  useKeptForm(keptAnchor, { key: restoreKept, restoring: true, restore });
  const reading = readRentalCart(cart, { byId, coreKinds, setPrice, currency, canUseNitrox });
  const { picked } = reading;
  const total = formatMoneyCents(reading.totalCents, currency, locale);
  const count = t("counterRentals.new.items", { count: picked.length });
  const toggle = (id: string) => changeCart({ type: "toggled", id });
  const checkInvoiceAddress = useCallback((fields: HTMLElement | null) => {
    if (!fields) return;
    setInvoiceAddressInvalid(
      Boolean(fields.querySelector('input[name^="customerAddress"]:invalid')),
    );
  }, []);
  const needsReview =
    picked.length > 0 &&
    (rentalCartIncomplete(cart, reading, coreKinds) ||
      (payment === "invoice" && invoiceAddressInvalid));

  return (
    <>
      <KeptCartFields anchor={keptAnchor} cart={cart} reading={reading} />
      <CounterRentalPicker groups={groups} pickedIds={pickedIds} toggle={toggle} />

      <div
        ref={reviewRef}
        id={`${billId}-review`}
        tabIndex={-1}
        className="scroll-mb-32 scroll-mt-24"
        onInput={(event) => {
          if (
            event.target instanceof HTMLInputElement &&
            event.target.name.startsWith("customerAddress")
          )
            checkInvoiceAddress(event.currentTarget);
        }}
      >
        <SectionCard title={t("counterRentals.new.pickedHeading")}>
          {picked.length === 0 ? (
            <p className="text-sm text-muted">{t("counterRentals.new.billEmpty")}</p>
          ) : (
            <div className="flex flex-col gap-6">
              <CartLines
                billId={billId}
                cart={cart}
                changeCart={changeCart}
                reading={reading}
                total={total}
                offer={props}
              />

              <CounterRentalPayment
                {...{ payment, payments, paymentNote }}
                invoiceExtras={
                  <div ref={checkInvoiceAddress} className="contents">
                    {invoiceExtras}
                  </div>
                }
                setPayment={(chosen) => changeCart({ type: "paymentChosen", payment: chosen })}
              />
            </div>
          )}
        </SectionCard>
      </div>

      <CartActions
        count={count}
        total={total}
        picked={picked}
        needsReview={needsReview}
        notice={notice}
        goToReview={() => focusUnanswered(reviewRef.current)}
      />
    </>
  );
}

/**
 * Enriched air going into a tank whose oxygen cleaning nobody recorded: said on the tank's row once
 * its gas passes the shop's fill method's line (above air for blending, above 40% for membrane or
 * premix), and nothing more.
 */
function O2CleanWarning({
  warning,
  fill,
  nitroxFillMethod,
}: {
  warning: string | null;
  fill: string;
  nitroxFillMethod: NitroxFillMethod;
}) {
  if (!warning || !o2CleanWarnsForFill(nitroxFillMethod, Number(fill))) return null;
  return (
    <FormStatus tone="warning">
      <span className="text-base">{warning}</span>
    </FormStatus>
  );
}

/** A tank's gas: a menu, never a typed figure, so nothing is rounded into a different mix. */
function TankFillField({
  unit,
  aria,
  hintId,
  fillOptions,
  nitroxFillMethod,
  canUseNitrox,
  retainedFill,
  rawFill,
  value,
  onChange,
  error,
}: {
  unit: Pick<PickerUnit, "id" | "o2CleanWarning">;
  aria: string;
  hintId: string;
  fillOptions: FillOption[];
  nitroxFillMethod: NitroxFillMethod;
  canUseNitrox: boolean;
  retainedFill: string | undefined;
  rawFill: string;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  const t = useStaffTranslations();
  const field = (
    <Field
      label={t("counterRentals.new.fillLabel")}
      error={error ? <span className="text-base">{error}</span> : undefined}
    >
      <Select
        name={`${FILL_FIELD_PREFIX}${unit.id}`}
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        required
        aria-label={aria}
        aria-describedby={retainedFill ? `${hintId} ${hintId}-${unit.id}-retained` : hintId}
        className={controlClass}
      >
        {fillOptions
          .filter((option) => canUseNitrox || option.value === "" || option.value === "21")
          .map((option) => (
            <option key={option.value} value={option.value} disabled={option.value === ""}>
              {option.label}
            </option>
          ))}
      </Select>
    </Field>
  );
  return (
    <>
      {field}
      {retainedFill ? (
        <p id={`${hintId}-${unit.id}-retained`} className="text-base text-muted">
          {t("counterRentals.new.fillRetained")} {retainedFill}
        </p>
      ) : null}
      <O2CleanWarning
        warning={unit.o2CleanWarning}
        fill={retainedFill ? rawFill : value}
        nitroxFillMethod={nitroxFillMethod}
      />
    </>
  );
}

function CounterRentalPayment({
  payment,
  payments,
  setPayment,
  paymentNote,
  invoiceExtras,
}: {
  payment: RentalPayment | null;
  payments: PaymentChoice[];
  setPayment: (payment: RentalPayment) => void;
  paymentNote: ReactNode;
  invoiceExtras: ReactNode;
}) {
  const t = useStaffTranslations();
  return (
    <>
      {" "}
      <div>
        <ChoiceFieldset
          legend={t("counterRentals.new.pay.heading")}
          required
          className="min-w-0"
          bodyClassName="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          {payments.map((choice) => (
            <ChoicePill
              key={choice.value}
              type="radio"
              name={PAYMENT_FIELD}
              value={choice.value}
              required
              checked={payment === choice.value}
              onChange={() => setPayment(choice.value)}
            >
              <span className="block font-medium">{choice.label}</span>
              {choice.hint ? <span className="block text-muted">{choice.hint}</span> : null}
            </ChoicePill>
          ))}
        </ChoiceFieldset>
        {paymentNote ? <p className="mt-3 text-sm text-muted">{paymentNote}</p> : null}
      </div>
      {payment === "invoice" ? invoiceExtras : null}
    </>
  );
}

function CounterRentalPickedItem({
  unit,
  inSet,
  price,
  fill,
  confirmed,
  hintId,
  payment,
  symbol,
  step,
  fillOptions,
  nitroxFillMethod,
  canUseNitrox,
  retainedFill,
  rawFill,
  error,
  onPrice,
  onFill,
  onConfirm,
  onRemove,
}: {
  unit: PickerUnit;
  inSet: boolean;
  price: string;
  fill: string;
  confirmed: boolean;
  hintId: string;
  payment: RentalPayment | null;
  symbol: string;
  step: string;
  fillOptions: FillOption[];
  nitroxFillMethod: NitroxFillMethod;
  canUseNitrox: boolean;
  retainedFill?: string;
  rawFill: string;
  error?: string;
  onPrice: (value: string) => void;
  onFill: (value: string) => void;
  onConfirm: (checked: boolean) => void;
  onRemove: () => void;
}) {
  const t = useStaffTranslations();
  return (
    <li className="flex flex-col gap-1 py-2">
      <input type="hidden" name={UNIT_FIELD} value={unit.id} />
      <div className="flex min-h-11 items-center gap-3">
        <p className="min-w-0 flex-1 text-base">
          <span className="font-medium">{unit.label}</span>
          {unit.size ? <span className="text-muted"> · {unit.size}</span> : null}
        </p>
        {inSet ? (
          <span className="w-28 shrink-0 text-end text-sm text-muted">
            {t("counterRentals.new.inSet")}
          </span>
        ) : (
          <input
            type="number"
            name={`${PRICE_FIELD_PREFIX}${unit.id}`}
            required={payment !== null && payment !== "none"}
            max={payment === "none" ? undefined : 100_000}
            min={0}
            step={step}
            value={price}
            onChange={(event) => onPrice(event.currentTarget.value)}
            aria-label={unit.priceAria}
            placeholder={symbol}
            className={PRICE_BOX_CLASS}
          />
        )}
        <TapButton
          aria-label={unit.removeAria}
          onClick={onRemove}
          className={buttonClass({ variant: "ghost", size: "icon" })}
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            className="size-4"
          >
            <path d="M6 6l12 12M18 6L6 18" />
          </svg>
        </TapButton>
      </div>
      {unit.blocked ? (
        <FormStatus tone="danger">
          <span className="text-base">{unit.blocked}</span>
        </FormStatus>
      ) : null}
      {!unit.fillAria && error ? (
        <FormStatus tone="danger">
          <span className="text-base">{error}</span>
        </FormStatus>
      ) : null}
      {unit.fillAria ? (
        <TankFillField
          unit={unit}
          aria={unit.fillAria}
          hintId={hintId}
          fillOptions={fillOptions}
          nitroxFillMethod={nitroxFillMethod}
          canUseNitrox={canUseNitrox}
          retainedFill={retainedFill}
          rawFill={rawFill}
          value={fill}
          onChange={onFill}
          error={error}
        />
      ) : null}
      {unit.confirmLabel ? (
        <ChoiceRow
          type="checkbox"
          required
          name={`${CONFIRM_FIELD_PREFIX}${unit.id}`}
          className="text-sm"
          checked={confirmed}
          onChange={(event) => onConfirm(event.currentTarget.checked)}
        >
          <span className="text-base">{unit.confirmLabel}</span>
        </ChoiceRow>
      ) : null}
    </li>
  );
}

function SetPriceRow({
  days,
  step,
  symbol,
  payment,
  figure,
  onFigure,
}: {
  days: number;
  step: string;
  symbol: string;
  payment: RentalPayment | null;
  figure: string;
  onFigure: (figure: string) => void;
}) {
  const t = useStaffTranslations();
  return (
    <li className="flex min-h-14 items-center gap-3 py-2">
      <p className="min-w-0 flex-1 text-sm font-medium">
        {t("counterRentals.new.setPrice", { count: days })}
      </p>
      <input
        type="number"
        name={SET_PRICE_FIELD}
        required={payment !== null && payment !== "none"}
        max={payment === "none" ? undefined : 100_000}
        min={0}
        step={step}
        value={figure}
        onChange={(event) => onFigure(event.currentTarget.value)}
        aria-label={t("counterRentals.new.setPrice", { count: days })}
        placeholder={symbol}
        className={PRICE_BOX_CLASS}
      />
      <span aria-hidden="true" className="size-11 shrink-0" />
    </li>
  );
}

function CartActions({
  count,
  total,
  picked,
  needsReview,
  notice,
  goToReview,
}: {
  count: string;
  total: string;
  picked: PickerUnit[];
  needsReview: boolean;
  notice: ReactNode;
  goToReview: () => void;
}) {
  const t = useStaffTranslations();
  const blocked = picked.length === 0 || picked.some((unit) => unit.blocked !== null);
  return (
    <StickyFormActions>
      <p className="me-auto text-base" aria-live="polite">
        <span className="font-medium">{count}</span>
        {picked.length > 0 ? <span className="tabular-nums text-muted"> · {total}</span> : null}
      </p>
      {notice}
      {needsReview ? (
        <TapButton disabled={blocked} className={buttonClass()} onClick={goToReview}>
          {t("counterRentals.new.review")}
        </TapButton>
      ) : (
        <SubmitButton
          pendingLabel={t("counterRentals.new.submitting")}
          disabled={blocked}
          className={buttonClass()}
        >
          {t("counterRentals.new.submit")}
        </SubmitButton>
      )}
    </StickyFormActions>
  );
}

type RentalCart = ReturnType<typeof emptyCart>;

function readRentalCart(
  cart: RentalCart,
  {
    byId,
    coreKinds,
    setPrice,
    currency,
    canUseNitrox,
  }: {
    byId: ReadonlyMap<string, PickerUnit>;
    coreKinds: GearItemKind[];
    setPrice: string | null;
    currency: string;
    canUseNitrox: boolean;
  },
) {
  const picked = cart.ids.flatMap((id) => byId.get(id) ?? []);
  const asSet =
    setPrice !== null &&
    isOneCoreSet(
      coreKinds,
      picked.map((unit) => unit.kind),
    );
  const priceOf = (unit: PickerUnit) => cart.prices[unit.id] ?? unit.price;
  const totalCents =
    (asSet ? centsOf(cart.setFigure, currency) : 0) +
    picked
      .filter((unit) => !(asSet && coreKinds.includes(unit.kind)))
      .reduce((sum, unit) => sum + centsOf(priceOf(unit), currency), 0);
  const rawFillOf = (unit: PickerUnit) => cart.fills[unit.id] ?? "";
  // Keep an earlier EANx choice visible in the draft, but never submit it or
  // silently replace it with air after the selected person loses eligibility.
  const fillOf = (unit: PickerUnit) => {
    const raw = rawFillOf(unit);
    return !canUseNitrox && isEnrichedFill(Number(raw)) ? "" : raw;
  };
  return { picked, asSet, priceOf, totalCents, rawFillOf, fillOf };
}

type RentalCartReading = ReturnType<typeof readRentalCart>;

function needsPrice(raw: string): boolean {
  const price = Number(raw);
  return raw.trim() === "" || !Number.isFinite(price) || price < 0 || price > 100_000;
}

function rentalCartIncomplete(
  { payment, setFigure, confirmed }: RentalCart,
  { picked, asSet, priceOf, fillOf }: RentalCartReading,
  coreKinds: GearItemKind[],
): boolean {
  return (
    !payment ||
    (payment !== "none" &&
      ((asSet && needsPrice(setFigure)) ||
        picked.some(
          (unit) => !(asSet && coreKinds.includes(unit.kind)) && needsPrice(priceOf(unit)),
        ))) ||
    picked.some(
      (unit) =>
        (unit.fillAria && !fillOf(unit)) || (unit.confirmLabel && !confirmed.includes(unit.id)),
    )
  );
}

function KeptCartFields({
  anchor,
  cart: { payment, setFigure, confirmed },
  reading: { picked, priceOf, rawFillOf },
}: {
  anchor: RefObject<HTMLInputElement | null>;
  cart: RentalCart;
  reading: RentalCartReading;
}) {
  // Save the supported cart before per-row fields use up the 80-name draft.
  const keptPicked = picked.slice(0, RENTAL_UNITS_MAX);
  return (
    <>
      <input
        ref={anchor}
        type="hidden"
        name={CART_UNITS_FIELD}
        value={keptPicked.map((unit) => unit.id).join(" ")}
      />
      <input type="hidden" name={CART_PAYMENT_FIELD} value={payment ?? ""} />
      <input type="hidden" name={CART_SET_PRICE_FIELD} value={setFigure} />
      <input
        type="hidden"
        name={CART_FILLS_FIELD}
        value={JSON.stringify(
          Object.fromEntries(
            keptPicked.filter((unit) => unit.fillAria).map((unit) => [unit.id, rawFillOf(unit)]),
          ),
        )}
      />
      <input
        type="hidden"
        name={CART_CONFIRMED_FIELD}
        value={keptPicked
          .filter((unit) => confirmed.includes(unit.id))
          .map((unit) => unit.id)
          .join(" ")}
      />
      {keptPicked.map((unit) => (
        <input
          key={unit.id}
          type="hidden"
          name={`${CART_PRICE_FIELD_PREFIX}${unit.id}`}
          value={priceOf(unit)}
        />
      ))}
    </>
  );
}

function CartLines({
  billId,
  cart,
  changeCart,
  reading,
  total,
  offer,
}: {
  billId: string;
  cart: RentalCart;
  changeCart: Dispatch<RentalCartChange>;
  reading: RentalCartReading;
  total: string;
  offer: CartOffer;
}) {
  const t = useStaffTranslations();
  const { setFigure, payment, confirmed } = cart;
  const { picked, asSet, priceOf, rawFillOf, fillOf } = reading;
  const {
    coreKinds,
    days,
    currency,
    locale,
    step,
    fillOptions,
    nitroxFillMethod,
    canUseNitrox,
    refusal,
  } = offer;
  const symbol = currencySymbol(currency, locale);
  return (
    <ul
      aria-label={t("counterRentals.new.pickedHeading")}
      id={billId}
      className="divide-y divide-border"
    >
      {asSet ? (
        <SetPriceRow
          days={days}
          step={step}
          symbol={symbol}
          payment={payment}
          figure={setFigure}
          onFigure={(figure) => changeCart({ type: "setPriced", figure })}
        />
      ) : null}
      {picked.map((unit) => (
        <CounterRentalPickedItem
          key={unit.id}
          unit={unit}
          inSet={asSet && coreKinds.includes(unit.kind)}
          price={priceOf(unit)}
          fill={fillOf(unit)}
          rawFill={rawFillOf(unit)}
          retainedFill={
            !canUseNitrox && isEnrichedFill(Number(rawFillOf(unit)))
              ? fillOptions.find((option) => option.value === rawFillOf(unit))?.label
              : undefined
          }
          canUseNitrox={canUseNitrox}
          confirmed={confirmed.includes(unit.id)}
          hintId={`${billId}-fill-hint`}
          {...{ payment, symbol, step, fillOptions, nitroxFillMethod }}
          error={counterRentalRowError(unit, refusal ?? null, rawFillOf(unit))}
          onPrice={(price) => changeCart({ type: "priced", id: unit.id, price })}
          onFill={(fill) => changeCart({ type: "filled", id: unit.id, fill })}
          onConfirm={(on) => changeCart({ type: "confirmed", id: unit.id, on })}
          onRemove={() => changeCart({ type: "toggled", id: unit.id })}
        />
      ))}
      {picked.some((unit) => unit.fillAria !== null) && (
        <li id={`${billId}-fill-hint`} className="py-2 text-base text-muted">
          {canUseNitrox
            ? t("counterRentals.new.fillHint")
            : t("counterRentals.new.fillUnavailable")}
        </li>
      )}
      <li className="flex min-h-12 items-center gap-3 pt-3">
        <p className="flex-1 font-medium">{t("counterRentals.new.total")}</p>
        <p className={FIGURE_INLINE_CLASS}>{total}</p>
        <span aria-hidden="true" className="size-11 shrink-0" />
      </li>
    </ul>
  );
}

type RentalCartChange = Parameters<typeof rentalCartReducer>[1];
type CartOffer = Pick<
  CounterRentalCartProps,
  | "coreKinds"
  | "days"
  | "currency"
  | "locale"
  | "step"
  | "fillOptions"
  | "nitroxFillMethod"
  | "canUseNitrox"
  | "refusal"
>;

function focusUnanswered(review: HTMLElement | null) {
  const target =
    review?.querySelector<HTMLElement>("input:invalid, select:invalid, textarea:invalid") ?? review;
  target?.scrollIntoView?.({ block: "center" });
  target?.focus();
}
