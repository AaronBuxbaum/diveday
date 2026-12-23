"use client";

import { useEffect } from "react";
import { keptTypedKey } from "@/components/kept-typed-scope";
import { isUuid } from "@/lib/platform/uuid";
import { nowMs } from "@/lib/time/clock";
import { INVOICE_FORM, readRetainedInvoice } from "../_lib/retained-invoice";

/** A successful create has landed on its order; this session's submitted draft is finished. */
export function ClearCreatedInvoice({ scope, receipt }: { scope: string; receipt: string }) {
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!isUuid(receipt)) return;
    try {
      const key = keptTypedKey(INVOICE_FORM, scope);
      const draft = readRetainedInvoice(window.sessionStorage.getItem(key), nowMs());
      if (draft?.attempt === receipt) window.sessionStorage.removeItem(key);
    } catch {
      /* Nothing persisted. */
    }
  }, [scope, receipt]);
  return null;
}
