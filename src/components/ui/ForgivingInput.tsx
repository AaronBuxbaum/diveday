"use client";

import { type ComponentPropsWithoutRef, useId, useState } from "react";
import type { StaffMessages } from "@/i18n/staff-messages";
import {
  formatWallTime,
  readTypedMoney,
  readTypedName,
  readTypedPhone,
  readTypedTime,
  type TypedReading,
} from "@/lib/people/forgiving-fields";

export type ForgivingKind = "time" | "phone" | "name" | "money";

export type ForgivingCopy = StaffMessages["shared"]["forgiving"];

/**
 * A text field that takes what a person would say and shows what it made of it (ADR
 * 20260906-before-you-ask): the reading shows under the box while focused, Escape restores the
 * typed text, and unreadable text submits as typed for the server to refuse. A hidden input submits
 * the canonical value. Never on a `NEVER_FORGIVING_FIELD_NAMES` field (Biome rule `forgivingNeverList`).
 */
export function ForgivingInput({
  kind,
  name,
  id,
  defaultValue = "",
  locale,
  currency = "usd",
  country = null,
  copy,
  className,
  onCanonicalChange,
  ...input
}: {
  kind: ForgivingKind;
  name: string;
  id?: string;
  defaultValue?: string;
  locale: string;
  currency?: string;
  /** ISO 3166-1 alpha-2, for a national number. */
  country?: string | null;
  copy: ForgivingCopy;
  className: string;
  /** For a panel that previews the result. */
  onCanonicalChange?: (canonical: string) => void;
} & Omit<
  ComponentPropsWithoutRef<"input">,
  "name" | "id" | "defaultValue" | "value" | "onChange" | "type" | "className"
>) {
  const read = (typed: string): TypedReading | null => {
    switch (kind) {
      case "time":
        return readTypedTime(typed, locale);
      case "phone":
        return readTypedPhone(typed, country);
      case "name":
        return readTypedName(typed);
      case "money":
        return readTypedMoney(typed, currency, locale);
    }
  };
  const settledLabel = (stored: string): string => {
    if (!stored) return "";
    if (kind === "time") return formatWallTime(stored, locale);
    return read(stored)?.label ?? stored;
  };

  // `raw` is what was last typed, so Escape can bring it back after blur settled the box.
  const [text, setText] = useState(() => settledLabel(defaultValue));
  const [raw, setRaw] = useState(text);
  const [focused, setFocused] = useState(false);
  // Untouched, the form submits `defaultValue` byte for byte, so saving a form rewrites nothing
  // nobody touched (`ForgivingInput.test.tsx`).
  const [touched, setTouched] = useState(false);
  const readingId = useId();
  const reading = read(text);
  // Untouched: what is on file. Then the reading, else the text as typed for the server to refuse.
  const canonical = touched ? (reading?.canonical ?? text) : defaultValue;
  const showReading = focused && reading !== null && reading.label !== text;

  return (
    <div className="flex flex-col gap-1">
      <input
        {...input}
        id={id}
        type="text"
        data-draft-for={name}
        inputMode={kind === "phone" ? "tel" : kind === "money" ? "decimal" : "text"}
        value={text}
        // Joins whatever `Field` wired rather than replacing it.
        aria-describedby={
          [showReading ? readingId : null, input["aria-describedby"]].filter(Boolean).join(" ") ||
          undefined
        }
        onChange={(event) => {
          const next = event.currentTarget.value;
          setTouched(true);
          // A value that arrives while unfocused (a draft, a pattern) settles at once.
          const arrived = !focused ? read(next) : null;
          setText(arrived ? arrived.label : next);
          setRaw(next);
          onCanonicalChange?.(read(next)?.canonical ?? next);
        }}
        onFocus={(event) => {
          setFocused(true);
          input.onFocus?.(event);
        }}
        onBlur={(event) => {
          setFocused(false);
          if (reading) setText(reading.label);
          input.onBlur?.(event);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape" && text !== raw) {
            event.preventDefault();
            setText(raw);
          }
          input.onKeyDown?.(event);
        }}
        className={className}
      />
      <input type="hidden" name={name} value={canonical} />
      {showReading ? (
        <p id={readingId} className="text-xs text-muted tabular-nums" aria-live="polite">
          <span className="font-medium text-foreground">{reading.label}</span>
          <span aria-hidden="true"> · </span>
          {copy.typedAs.replace("{raw}", raw)}
        </p>
      ) : null}
    </div>
  );
}
