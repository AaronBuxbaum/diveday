import { buttonClass } from "@/components/ui/button";
import { ChoiceFieldset, controlClass, Field, FieldGrid } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { TapButton } from "@/components/ui/TapButton";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import type { PurchaseRow } from "./purchase-rows";

const KINDS = ["merchandise", "rental", "other", "pass_through_fee"] as const;

export function PurchaseLineFields({
  row,
  index,
  currency,
  step,
  change,
  remove,
  removable,
  descriptionRef,
}: {
  row: PurchaseRow;
  index: number;
  currency: string;
  step: string;
  change: (change: Partial<Omit<PurchaseRow, "id">>) => void;
  remove: () => void;
  removable: boolean;
  descriptionRef: (node: HTMLInputElement | null) => void;
}) {
  const t = useStaffTranslations();
  return (
    <ChoiceFieldset
      legend={`${t("orders.purchase.item")} ${index + 1}`}
      className="rounded-lg border border-border p-4"
      bodyClassName="space-y-3"
    >
      <FieldGrid columns={2}>
        <Field label={t("orders.purchase.item")}>
          <input
            ref={descriptionRef}
            type="text"
            name={`description-${index}`}
            required
            maxLength={200}
            className={controlClass}
            value={row.description}
            onChange={(event) => change({ description: event.target.value })}
          />
        </Field>
        <Field label={t("orders.new.lineItemKindLabel")}>
          <Select
            name={`kind-${index}`}
            className={controlClass}
            value={row.kind}
            onChange={(event) => change({ kind: event.target.value })}
          >
            {KINDS.map((value) => (
              <option key={value} value={value}>
                {t(`orders.new.kind.${value}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("orders.new.quantityLabel")}>
          <input
            type="number"
            name={`quantity-${index}`}
            min={1}
            max={100}
            step={1}
            required
            className={controlClass}
            value={row.quantity}
            onChange={(event) => change({ quantity: event.target.value })}
          />
        </Field>
        <Field label={t("orders.new.unitPriceLabel", { currency: currency.toUpperCase() })}>
          <input
            type="number"
            inputMode="decimal"
            name={`unitAmount-${index}`}
            min={0}
            max={100000}
            step={step}
            required
            className={controlClass}
            value={row.unitAmount}
            onChange={(event) => change({ unitAmount: event.target.value })}
          />
        </Field>
      </FieldGrid>
      {removable ? (
        <TapButton className={buttonClass({ variant: "ghost" })} onClick={remove}>
          {t("orders.new.removeItem")}
        </TapButton>
      ) : null}
    </ChoiceFieldset>
  );
}
