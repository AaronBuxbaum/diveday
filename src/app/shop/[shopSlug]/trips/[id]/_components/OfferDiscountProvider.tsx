"use client";

import { createContext, type ReactNode, useContext, useState } from "react";

type Discount = { on: boolean; amount: string; kind: "percent" | "amount" };

const DiscountState = createContext<{
  discount: Discount;
  set: (next: Partial<Discount>) => void;
} | null>(null);

/** The discount above the list and how to change it, or null outside a list of offers. */
export const useOfferDiscount = () => useContext(DiscountState);

/** **One discount, riding with every row's Offer** (H-20261005-one-interest-table-names). */
export function OfferDiscountProvider({ children }: { children: ReactNode }) {
  const [discount, setDiscount] = useState<Discount>({ on: false, amount: "25", kind: "percent" });
  return (
    <DiscountState.Provider
      value={{ discount, set: (next) => setDiscount((was) => ({ ...was, ...next })) }}
    >
      {children}
    </DiscountState.Provider>
  );
}

/**
 * True while the disclosure is open with a blank amount: a discount the staffer asked for and has
 * not given.
 */
export function useOfferDiscountBlank(): boolean {
  const state = useContext(DiscountState);
  return state?.discount.on === true && state.discount.amount.trim() === "";
}

/**
 * The discount's fields inside one row's Offer form, posted only while the disclosure is open with
 * an amount in it.
 */
export function OfferDiscountRider() {
  const state = useContext(DiscountState);
  if (!state?.discount.on || state.discount.amount.trim() === "") return null;
  return (
    <>
      <input type="hidden" name="discount" value={state.discount.amount} />
      <input type="hidden" name="discountKind" value={state.discount.kind} />
    </>
  );
}
