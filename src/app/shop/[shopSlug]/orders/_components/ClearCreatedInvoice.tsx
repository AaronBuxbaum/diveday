"use client";

import { keptTypedKey } from "@/components/kept-typed-scope";
import { useForgetOnLanding } from "@/components/use-kept-form";
import { isUuid } from "@/lib/platform/uuid";
import { nowMs } from "@/lib/time/clock";
import { INVOICE_FORM, readRetainedInvoice } from "../_lib/retained-invoice";

/** A successful create has landed on its order; this session's submitted draft is finished. */
export function ClearCreatedInvoice({ scope, receipt }: { scope: string; receipt: string }) {
  useForgetOnLanding(isUuid(receipt) ? `${scope}.${receipt}` : null, () => {
    try {
      const key = keptTypedKey(INVOICE_FORM, scope);
      const draft = readRetainedInvoice(window.sessionStorage.getItem(key), nowMs());
      if (draft?.attempt === receipt) window.sessionStorage.removeItem(key);
    } catch {
      /* Nothing persisted. */
    }
  });
  return null;
}
