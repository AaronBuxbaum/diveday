import type { ReactNode } from "react";

/**
 * The one sliding on/off switch, for a setting that applies the moment it is tapped; a choice that
 * waits for a form submit stays a checkbox (`ChoiceRow`). A real checkbox with `role="switch"`
 * inside a `<label>`, a 44px target, a bare `transition-transform`, never on paper. The travel is a
 * physical `translate-x-5`: no right-to-left locale ships yet.
 */
export function Switch({
  checked,
  disabled = false,
  busy = false,
  onChange,
  label,
  className = "",
}: {
  checked: boolean;
  disabled?: boolean;
  busy?: boolean;
  onChange: (checked: boolean) => void;
  /** Its accessible name. */
  label: ReactNode;
  className?: string;
}) {
  return (
    <label
      className={`group inline-flex min-h-11 shrink-0 cursor-pointer items-center gap-3 rounded-lg border border-border bg-surface-sunken p-3 text-sm font-medium text-muted transition-colors hover:border-border-strong hover:text-foreground ${className}`.trim()}
    >
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        aria-busy={busy || undefined}
        aria-disabled={busy || disabled || undefined}
        onClick={(event) => {
          if (busy) event.preventDefault();
        }}
        // Redundant to a browser but required by the lint rule; derived from `checked`.
        aria-checked={checked}
        onChange={(event) => {
          if (!busy) onChange(event.target.checked);
        }}
        className="peer sr-only"
      />
      {/* Decorative: the input carries the state and the label the name. */}
      <span
        aria-hidden="true"
        className="relative h-6 w-11 shrink-0 rounded-full bg-border transition-colors after:absolute after:top-1 after:start-1 after:size-4 after:rounded-full after:bg-surface after:shadow-sm after:transition-transform peer-checked:bg-primary peer-checked:after:translate-x-5 peer-focus-visible:focus-ring"
      />
      {label}
    </label>
  );
}
