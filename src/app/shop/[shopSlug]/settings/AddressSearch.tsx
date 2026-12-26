"use client";

import { useActionState, useId, useReducer, useRef, useState, useTransition } from "react";
import { buttonClass } from "@/components/ui/button";
import { controlClass, Field, FieldGrid } from "@/components/ui/form";
import { TapButton } from "@/components/ui/TapButton";
import { useDebouncedCall } from "@/components/use-debounced-call";
import type { StaffTranslator } from "@/i18n/staff-messages";
import { useStaffTranslations } from "@/i18n/use-staff-translations";
import {
  isLookupWorthy,
  MAX_ADDRESS_QUERY_LENGTH,
  type PlaceSuggestion,
  type ShopAddressFields,
} from "@/lib/shop-setup/address-lookup";
import { addressSuggestionsReducer } from "./address-suggestions";
import { saveAddressAction, suggestAddressAction } from "./shop-actions";

/** How long to wait after the last keystroke before spending a billed request. */
const DEBOUNCE_MS = 400;

const EMPTY_ADDRESS: ShopAddressFields = {
  addressStreet: "",
  addressLocality: "",
  addressRegion: "",
  addressPostalCode: "",
  addressCountry: "",
};

function isSet(address: ShopAddressFields): boolean {
  const { latitude, longitude, ...textFields } = address;
  return Object.values(textFields).some((value) => value.length > 0);
}

/** The stored address as a person reads it: street, then everything else. */
function addressLines(address: ShopAddressFields): string[] {
  const rest = [
    [address.addressLocality, address.addressRegion].filter(Boolean).join(", "),
    address.addressPostalCode,
    address.addressCountry,
  ]
    .filter(Boolean)
    .join(" ");
  return [address.addressStreet, rest].filter(Boolean);
}

/** Every field the action's schema reads, as strings a hidden input can hold. */
function toFieldValues(address: ShopAddressFields): Record<string, string> {
  return {
    addressStreet: address.addressStreet,
    addressLocality: address.addressLocality,
    addressRegion: address.addressRegion,
    addressPostalCode: address.addressPostalCode,
    addressCountry: address.addressCountry,
    // `""` is exactly what `addressSchema` accepts for "this place has no coordinates", so an
    // absent value and an empty box are the same answer and the form's field list can stay fixed.
    latitude: address.latitude == null ? "" : String(address.latitude),
    longitude: address.longitude == null ? "" : String(address.longitude),
  };
}

function setField(form: HTMLFormElement, name: string, value: string) {
  const field = form.elements.namedItem(name);
  if (field instanceof HTMLInputElement) field.value = value;
}

/** The shop's address: one search box, and the address it found. */
export function AddressSearch({
  initial,
  enabled,
}: {
  initial: ShopAddressFields;
  enabled: boolean;
}) {
  const t = useStaffTranslations();
  // The saved address, held locally so the picked one is on screen during the round-trip.
  const [address, setAddress] = useState(initial);
  const [query, setQuery] = useState("");
  const [list, changeList] = useReducer(addressSuggestionsReducer, { at: "idle" });
  const suggestions = list.at === "open" ? list.suggestions : [];
  const active = list.at === "open" ? list.active : null;
  const [isPending, startTransition] = useTransition();
  // *Which* control started the save, for the Remove button's own label.
  const [savingKind, setSavingKind] = useState<"picking" | "removing">("picking");
  const formRef = useRef<HTMLFormElement>(null);
  // The action is reached through a real `<form>` submit, and that is the whole point rather than a
  // style choice: `saveAddressAction` redirects on its validation-failure branch, and
  // `PreserveFormScroll` can only remember the viewport for a mutation that fires a `submit` DOM
  // event.
  const [, saveAction, isSaving] = useActionState(async (_previous: null, formData: FormData) => {
    await saveAddressAction(formData);
    return null;
  }, null);
  const saving = isSaving ? savingKind : "none";
  // Guards against an out-of-order response overwriting a newer one: only the
  // most recent request may set state.
  const requestSeq = useRef(0);
  // The last query actually sent.
  const lastSent = useRef<string | null>(null);
  // Keep the last successful answer so briefly shortening a query can hide the
  // list without making the same billed lookup again when the query returns.
  const lastSuccessfulLookup = useRef<{
    query: string;
    suggestions: PlaceSuggestion[];
  } | null>(null);

  function runLookup(value: string) {
    if (!isLookupWorthy(value)) {
      // A pending response for the previous query must not repopulate the list after this shorter
      // query has cleared it.
      requestSeq.current += 1;
      if (lastSuccessfulLookup.current?.query !== lastSent.current) lastSent.current = null;
      changeList({ type: "closed" });
      return;
    }
    const normalizedQuery = value.trim();
    // Reuse a completed answer when the same query returns after being shortened.
    if (normalizedQuery === lastSent.current) {
      const cached = lastSuccessfulLookup.current;
      if (cached?.query === normalizedQuery) {
        const { suggestions: found } = cached;
        changeList({ type: "answered", result: { status: "ok", suggestions: found } });
      }
      return;
    }
    const seq = ++requestSeq.current;
    lastSent.current = normalizedQuery;
    startTransition(async () => {
      const result = await suggestAddressAction(value);
      if (seq !== requestSeq.current) return;
      if (result.status === "ok") {
        lastSuccessfulLookup.current = { query: normalizedQuery, suggestions: result.suggestions };
      } else if (result.status !== "too_short") {
        // Nothing was learned about this query, so let it be asked again.
        lastSent.current = null;
      }
      changeList({ type: "answered", result });
    });
  }

  const lookup = useDebouncedCall(DEBOUNCE_MS);
  function onQueryChange(value: string) {
    setQuery(value);
    lookup.call(() => runLookup(value));
  }

  /** A pick is the save. */
  function commit(next: ShopAddressFields, kind: "picking" | "removing") {
    setAddress(next);
    setQuery("");
    changeList({ type: "closed" });
    // Cancel a debounce still in flight: a lookup landing after the save would
    // reopen the list under an address that is already stored.
    lookup.cancel();
    requestSeq.current += 1;
    lastSent.current = null;
    setSavingKind(kind);
    const form = formRef.current;
    if (!form) return;
    for (const [field, value] of Object.entries(toFieldValues(next))) setField(form, field, value);
    // Not `form.submit()`, which bypasses the submit event entirely — the event
    // is the thing being restored here.
    form.requestSubmit();
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (suggestions.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      changeList({ type: "stepped", by: 1 });
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      changeList({ type: "stepped", by: -1 });
    } else if (event.key === "Enter" && active !== null) {
      // Only when a row is highlighted — otherwise Enter belongs to the page.
      event.preventDefault();
      const highlighted = suggestions[active];
      if (highlighted) commit(highlighted.address, "picking");
    } else if (event.key === "Escape") {
      changeList({ type: "closed" });
    }
  }

  return (
    <div className="mt-4 grid gap-4">
      <form ref={formRef} action={saveAction} className="hidden">
        {Object.keys(toFieldValues(EMPTY_ADDRESS)).map((field) => (
          <input key={field} type="hidden" name={field} />
        ))}
      </form>
      {enabled ? (
        <div>
          <FieldGrid>
            <AddressCombobox
              query={query}
              onQueryChange={onQueryChange}
              onKeyDown={onKeyDown}
              suggestions={suggestions}
              active={active}
              pick={(found) => commit(found, "picking")}
              point={(index) => changeList({ type: "pointed", index })}
            />
          </FieldGrid>
          <p aria-live="polite" className="mt-1 min-h-5 text-sm text-muted">
            {lookupMessage(t, { saving: saving !== "none", searching: isPending, at: list.at })}
          </p>
        </div>
      ) : (
        // Not an error and not a dead box: a deployment with no geocoder
        // credentials is the ordinary local and self-hosted case.
        <p className="text-sm text-muted">{t("settings.main.address.notConfigured")}</p>
      )}

      <CurrentAddress
        address={address}
        saving={saving}
        remove={() => commit(EMPTY_ADDRESS, "removing")}
      />
    </div>
  );
}

function AddressCombobox({
  query,
  onQueryChange,
  onKeyDown,
  suggestions,
  active,
  pick,
  point,
}: {
  query: string;
  onQueryChange: (value: string) => void;
  onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => void;
  suggestions: PlaceSuggestion[];
  active: number | null;
  pick: (address: ShopAddressFields) => void;
  point: (index: number) => void;
}) {
  const t = useStaffTranslations();
  const listId = useId();
  const optionId = (index: number) => `${listId}-option-${index}`;
  return (
    <Field
      label={t("settings.main.address.searchLabel")}
      hint={t("settings.main.optionalHint")}
      htmlFor={`${listId}-search`}
    >
      <div className="relative">
        <input
          id={`${listId}-search`}
          type="text"
          role="combobox"
          aria-expanded={suggestions.length > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active !== null ? optionId(active) : undefined}
          autoComplete="off"
          maxLength={MAX_ADDRESS_QUERY_LENGTH}
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={onKeyDown}
          placeholder={t("settings.main.address.searchPlaceholder")}
          className={controlClass}
        />
        {suggestions.length > 0 ? (
          // `listbox`/`option` rather than a bare list: the input above is a `combobox`
          // whose `aria-controls` and `aria-activedescendant` both point in here, and a
          // screen reader only announces "3 of 5" for rows that carry the role those
          // attributes promise.
          <div
            id={listId}
            role="listbox"
            aria-label={t("settings.main.address.suggestionsLabel")}
            className="absolute z-20 mt-1 w-full overflow-hidden rounded-lg border border-border bg-surface shadow-lg"
          >
            {suggestions.map((suggestion, index) => (
              <button
                key={suggestion.id}
                type="button"
                role="option"
                aria-selected={index === active}
                id={optionId(index)}
                // `onMouseDown` rather than `onClick`: the click would
                // land after the input's blur, by which point a future
                // blur-to-close would already have unmounted this row.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(suggestion.address);
                }}
                onMouseEnter={() => point(index)}
                className={`block w-full px-3 py-2 text-start text-sm ${
                  index === active ? "bg-surface-sunken" : ""
                }`}
              >
                {suggestion.label}
                {suggestion.detail ? (
                  <span className="block text-xs text-muted">{suggestion.detail}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </Field>
  );
}

function CurrentAddress({
  address,
  saving,
  remove,
}: {
  address: ShopAddressFields;
  saving: "none" | "picking" | "removing";
  remove: () => void;
}) {
  const t = useStaffTranslations();
  const lines = addressLines(address);
  return (
    <div>
      <h4 className="text-sm font-medium">{t("settings.main.address.currentLabel")}</h4>
      {lines.length > 0 ? (
        <address className="mt-1 text-sm text-muted not-italic">
          {lines.map((line) => (
            <span key={line} className="block">
              {line}
            </span>
          ))}
        </address>
      ) : (
        <p className="mt-1 text-sm text-muted">{t("settings.main.address.noneSet")}</p>
      )}
      {isSet(address) ? (
        <TapButton
          onClick={remove}
          disabled={saving !== "none"}
          // `flush` lines the label up with the address above it rather than
          // indenting it — a borderless button's box is invisible, so its
          // padding reads as a stray indent instead of as the control's edge.
          className={buttonClass({
            variant: "danger-ghost",
            size: "sm",
            flush: true,
            className: "mt-1",
          })}
        >
          {saving === "removing" ? t("words.busy.removing") : t("settings.main.address.remove")}
        </TapButton>
      ) : null}
    </div>
  );
}

function lookupMessage(
  t: StaffTranslator,
  { saving, searching, at }: { saving: boolean; searching: boolean; at: string },
): string {
  return saving
    ? t("words.busy.saving")
    : searching
      ? t("settings.main.address.searching")
      : at === "none"
        ? t("settings.main.address.noMatches")
        : at === "resting"
          ? t("settings.main.address.lookupResting")
          : at === "failed"
            ? t("settings.main.address.lookupFailed")
            : "";
}
