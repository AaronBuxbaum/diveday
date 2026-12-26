"use client";

import { useId } from "react";
import { SummaryCaret } from "@/components/ui/disclosure";
import { controlClass } from "@/components/ui/form";
import { Select } from "@/components/ui/Select";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { useOfferDiscount } from "./OfferDiscountProvider";

/** The disclosure above the list: open is "with a discount", its fields the discount. */
export function OfferDiscountDisclosure({
  currencySymbol,
}: {
  /** What the "amount" option shows. */
  currencySymbol: string;
}) {
  const t = useStaffTranslations();
  const state = useOfferDiscount();
  const hintId = useId();
  if (!state) return null;
  const { discount, set } = state;
  return (
    <details
      data-offer-discount=""
      open={discount.on}
      onToggle={(event) => set({ on: event.currentTarget.open })}
      className="group/discount"
    >
      <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 text-sm font-medium text-primary [&::-webkit-details-marker]:hidden">
        <SummaryCaret className="group-open/discount:rotate-90" />
        {t("trips.whoWantsIn.addDiscount")}
      </summary>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 pb-2">
        <div className="flex items-center gap-1.5">
          <div className="w-24">
            <input
              type="number"
              inputMode="decimal"
              min={1}
              step="any"
              value={discount.amount}
              onChange={(event) => set({ amount: event.target.value })}
              aria-label={t("trips.lastMinute.discountPercentAriaLabel")}
              aria-describedby={hintId}
              className={`${controlClass} tabular-nums`}
            />
          </div>
          <div className="w-20 shrink-0">
            <Select
              value={discount.kind}
              onChange={(event) =>
                set({ kind: event.target.value === "amount" ? "amount" : "percent" })
              }
              aria-label={t("trips.lastMinute.discountKindAriaLabel")}
              className={controlClass}
            >
              <option value="percent">%</option>
              <option value="amount">{currencySymbol}</option>
            </Select>
          </div>
        </div>
        <p id={hintId} className="text-xs text-muted">
          {t("trips.whoWantsIn.discountHint")}
        </p>
      </div>
    </details>
  );
}
