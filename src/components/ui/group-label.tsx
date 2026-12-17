import type { ReactNode } from "react";
import type { ToneName } from "./tone";

/**
 * The ledger's group label, in its own module so a client picker does not pull in the row menu;
 * `scripts/perf-budget.mjs` fails a build whose shared floor carries `data-row-menu-open`.
 */

/** A group label is quiet by default; `primary` marks the one current group in a run. */
const GROUP_LABEL_INK = {
  muted: "text-muted",
  primary: "text-primary",
  success: "text-success",
  warning: "text-warning-strong",
  danger: "text-danger",
} as const satisfies Record<GroupLabelTone, string>;

export type GroupLabelTone =
  | "muted"
  | Extract<ToneName, "primary" | "success" | "warning" | "danger">;

/**
 * The small-caps line that owns a group's shared facts. A function because the ink is part of the
 * spelling: an appended `text-*` would race `text-muted` in Tailwind's emission order.
 */
export function groupLabelClass(tone: GroupLabelTone = "muted") {
  return `text-xs font-semibold tracking-[0.14em] ${GROUP_LABEL_INK[tone]} uppercase`;
}

/** Shared with a folded group's `<summary>`, which lays out the same parts itself. */
export const GROUP_META_CLASS = "shrink-0 text-xs font-medium text-muted tabular-nums";

/** `p` for chrome that is not page structure. */
export type GroupLabelElement = "h2" | "h3" | "h4" | "p";

export function GroupLabel({
  children,
  meta,
  as: Label = "p",
  id,
  tone = "muted",
  className = "",
}: {
  children: ReactNode;
  /** Quiet tabular facts ("3 orders · $412.75"). */
  meta?: ReactNode;
  as?: GroupLabelElement;
  /** For `aria-labelledby` and a fragment target. */
  id?: string;
  tone?: GroupLabelTone;
  className?: string;
}) {
  // `className` lands on the label element, where a fragment target's `scroll-mt-*` must sit.
  const label = (
    <Label id={id} className={`${groupLabelClass(tone)} ${className}`.trim()}>
      {children}
    </Label>
  );
  if (meta == null) return label;
  return (
    <div data-device-text-row="" className="flex items-baseline justify-between gap-3">
      {label}
      <span className={GROUP_META_CLASS}>{meta}</span>
    </div>
  );
}
