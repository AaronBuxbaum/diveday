import type { ComponentPropsWithRef } from "react";
import { controlClass } from "./form";

export function SearchField({
  id,
  label,
  className = "",
  ...input
}: {
  id: string;
  /** The accessible name — "Search divers", "Scan or search diver". */
  label: string;
  /** Sizes the box. `controlClass` already sets `w-full`; the wrapper decides the width. */
  className?: string;
} & Omit<ComponentPropsWithRef<"input">, "id" | "type" | "className" | "children" | "size">) {
  return (
    // An empty search box prints as an empty rectangle with a magnifier in
    // it, so it stays off the paper; one holding a query keeps it, because
    // the list beneath is that query's answer.
    <div className={`relative ${className}`.trim()}>
      <label className="sr-only" htmlFor={id}>
        {label}
      </label>
      {/* The same magnifier the ⌘K trigger draws, so a search box and the
          search door share one face. Positioned on the input's own inset and
          inert, so a tap on it lands in the box. */}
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
 * Native temporal input with a decorative trailing glyph. Native props and
 * refs pass through. Keep the browser picker indicator transparent rather than
 * hidden so its hit target remains usable beneath the glyph; Firefox's extra
 * native glyph is an accepted platform difference. See
 * docs/design/forms-and-controls.md.
 */
