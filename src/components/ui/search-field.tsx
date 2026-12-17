import type { ComponentPropsWithRef } from "react";
import { controlClass } from "./form";

export function SearchField({
  id,
  label,
  className = "",
  ...input
}: {
  id: string;
  /** The accessible name. */
  label: string;
  className?: string;
} & Omit<ComponentPropsWithRef<"input">, "id" | "type" | "className" | "children" | "size">) {
  return (
    // An empty box stays off the paper; one holding a query prints, since the list answers it.
    <div className={`relative ${className}`.trim()}>
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      {/* The ⌘K trigger's magnifier, inert so a tap lands in the box. */}
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-muted"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m21 21-4.3-4.3" />
      </svg>
      <input
        id={id}
        type="search"
        inputMode="search"
        autoComplete="off"
        maxLength={120}
        {...input}
        className={`${controlClass} ps-9`}
      />
    </div>
  );
}

/**
 * Native temporal input with a decorative glyph; the picker indicator stays transparent, not
 * hidden, so its hit target works beneath it (docs/design/forms-and-controls.md).
 */
