"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { keptTypedKey } from "@/components/kept-typed-scope";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field } from "@/components/ui/form";
import type { OrderableCustomer } from "@/db/money/orders";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import { isRecord } from "@/lib/platform/unknown-value";
import { MINUTE_MS, nowMs } from "@/lib/time/clock";
import { searchOrderCustomersAction } from "../customer-search-actions";

/** A refusal comes back in a second; a chosen customer older than this is a different visit. */
const KEPT_FOR_MS = 10 * MINUTE_MS;

function readKeptCustomer(key: string): OrderableCustomer | null {
  try {
    const raw = window.sessionStorage.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    const { at, customer } = parsed;
    if (typeof at !== "number" || nowMs() - at > KEPT_FOR_MS) return null;
    if (!isRecord(customer)) return null;
    if (typeof customer.id !== "string" || typeof customer.fullName !== "string") return null;
    return {
      id: customer.id,
      fullName: customer.fullName,
      email: typeof customer.email === "string" ? customer.email : null,
    };
  } catch {
    return null;
  }
}

function writeKeptCustomer(key: string, customer: OrderableCustomer | null) {
  try {
    if (customer) window.sessionStorage.setItem(key, JSON.stringify({ at: nowMs(), customer }));
    else window.sessionStorage.removeItem(key);
  } catch {
    // Storage refused: a refusal then shows the search box again, as before.
  }
}

/** How long typing rests before the search is asked; a name is typed in bursts. */
const SEARCH_PAUSE_MS = 200;

/**
 * **Who the order is for, found by typing**: one `<select>` of every live person would be
 * thousands of options for a shop with years of divers.
 */
export function CustomerPicker({
  name,
  initial,
  emptyValue = "",
  required = false,
  description,
  onChange,
  walkIn = false,
  keep,
}: {
  name: string;
  initial: OrderableCustomer | null;
  emptyValue?: string;
  required?: boolean;
  description?: string;
  onChange?: (personId: string) => void;
  walkIn?: boolean;
  /**
   * Keeps the chosen person for this tab so a refusal of the form still shows
   * who was chosen: the form's scope, and whether this page is that refusal.
   */
  keep?: { scope: string; restore: boolean };
}) {
  const t = useStaffTranslations();
  const chooseMessage = walkIn
    ? t("orders.localDue.payerRequired")
    : t("orders.new.chooseCustomer");
  const [chosen, setChosen] = useState<OrderableCustomer | null>(initial);
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<{
    query: string;
    customers: OrderableCustomer[];
    more: boolean;
  } | null>(null);
  const [, startSearch] = useTransition();
  const asked = useRef(0);
  const box = useRef<HTMLInputElement>(null);
  const resultsId = useId();

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    const typed = query.trim();
    if (!typed) {
      setAnswer(null);
      return;
    }
    const ask = ++asked.current;
    // allow-effects: over the limit when the rule was set
    const timer = setTimeout(() => {
      startSearch(async () => {
        const found = await searchOrderCustomersAction(typed);
        // Only the newest question's answer lands; a slow early one is dropped.
        if (ask === asked.current) setAnswer({ query: typed, ...found });
      });
    }, SEARCH_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const keptKey = keep ? keptTypedKey("order-customer", keep.scope) : null;
  const restoring = keep?.restore ?? false;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (!keptKey) return;
    if (!restoring) {
      writeKeptCustomer(keptKey, null);
      return;
    }
    const kept = readKeptCustomer(keptKey);
    if (!kept) return;
    setChosen((now) => now ?? kept);
    onChangeRef.current?.(kept.id);
  }, [keptKey, restoring]);

  // A required picker refuses the send while nobody is chosen, on the box.
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    box.current?.setCustomValidity(required && !chosen ? chooseMessage : "");
  }, [required, chosen, chooseMessage]);

  function choose(customer: OrderableCustomer | null) {
    setChosen(customer);
    if (keptKey) writeKeptCustomer(keptKey, customer);
    setQuery("");
    setAnswer(null);
    onChange?.(customer?.id ?? emptyValue);
    // allow-effects: over the limit when the rule was set
    if (!customer) requestAnimationFrame(() => box.current?.focus());
  }

  return (
    <div>
      <input type="hidden" name={name} value={chosen?.id ?? emptyValue} />
      {chosen ? (
        <Field label={t("orders.new.customerLabel")} description={description} group>
          <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-medium">{chosen.fullName}</span>
            {chosen.email ? <span className="text-sm text-muted">{chosen.email}</span> : null}
            <button
              type="button"
              className={buttonClass({ variant: "link", flush: "padded" })}
              onClick={() => choose(null)}
            >
              {t("orders.new.changeCustomer")}
            </button>
          </div>
        </Field>
      ) : (
        <Field label={t("orders.new.customerLabel")} description={description}>
          <input
            ref={box}
            type="search"
            autoComplete="off"
            spellCheck={false}
            maxLength={100}
            placeholder={
              walkIn ? t("orders.purchase.walkInPlaceholder") : t("orders.new.customerPlaceholder")
            }
            aria-controls={resultsId}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className={controlClass}
          />
        </Field>
      )}
      {!chosen && answer && answer.query === query.trim() ? (
        <div id={resultsId} aria-live="polite" className="mt-2">
          {answer.customers.length === 0 ? (
            <p className="text-sm text-muted">{t("orders.new.noCustomerMatches")}</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {answer.customers.map((customer) => (
                <li key={customer.id}>
                  <button
                    type="button"
                    className="flex min-h-11 w-full flex-col items-start px-3 py-2 text-start hover:bg-foreground/5"
                    onClick={() => choose(customer)}
                  >
                    <span className="font-medium">{customer.fullName}</span>
                    {customer.email ? (
                      <span className="text-sm text-muted">{customer.email}</span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {answer.more ? (
            <p className="mt-2 text-sm text-muted">{t("orders.new.moreCustomerMatches")}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
