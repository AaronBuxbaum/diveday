"use client";

import { useState } from "react";
import { controlClass } from "@/components/ui/form";
import { DIVEDAY_BRAND_COLOR, parseBrandColor } from "@/lib/shop-setup/brand";

/**
 * The brand colour, as a picker and a hex field that agree (Harbor, ADR
 * 20260901-diveday-reimagined, decision 2).
 */
export function BrandColorField({
  initial,
  label,
  pickerLabel,
  placeholder,
}: {
  initial: string | null;
  /** The hex field's own name, the field's caption. */
  label: string;
  pickerLabel: string;
  placeholder: string;
}) {
  const [value, setValue] = useState(initial ?? "");
  // The server's own normalization, so the preview is what Save will store:
  // six digits with or without the `#`.
  const picked = parseBrandColor(value).value ?? DIVEDAY_BRAND_COLOR;
  return (
    <div className="device-text-brand-color flex items-center gap-3">
      <input
        type="color"
        aria-label={pickerLabel}
        value={picked}
        onChange={(event) => setValue(event.target.value)}
        className="size-11 shrink-0 cursor-pointer rounded-lg border border-border-strong bg-surface p-1"
      />
      <input
        name="brandColor"
        type="text"
        maxLength={7}
        pattern="#?[0-9a-fA-F]{6}"
        value={value}
        onChange={(event) => setValue(event.target.value)}
        aria-label={label}
        placeholder={placeholder}
        className={controlClass}
      />
    </div>
  );
}
