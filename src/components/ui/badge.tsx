import { StatusMark } from "./StatusMark";
import { type ToneName, toneMark as toneToMark } from "./tone";

/** Canonical status pill. */

const toneClass = {
  primary: "bg-primary-tint text-primary",
  // `-strong` ink clears AA on its fill, and `-tint` is opaque, so the pill measures the same on
  // any background a badge lands on.
  success: "bg-success-tint text-success-strong",
  warning: "bg-warning-tint text-warning-strong",
  danger: "bg-danger-tint text-danger",
  // Close to its surface, so it keeps an edge: an inset ring, which takes no room.
  neutral: "ring-1 ring-inset ring-border bg-surface-sunken text-muted",
} as const satisfies Record<ToneName, string>;

export type BadgeTone = ToneName;

const sizeClass = {
  sm: "px-2.5 py-1 text-xs",
  md: "px-3 py-1 text-sm",
  // Critical text a person decides on, floored at 16px (principles.md §2).
  lg: "px-3.5 py-1 text-base",
} as const;

export type BadgeSize = keyof typeof sizeClass;

export function Badge({
  tone = "neutral",
  size = "md",
  tabularNums = false,
  toneMark = true,
  wraps = false,
  className = "",
  children,
}: {
  tone?: BadgeTone;
  size?: BadgeSize;
  tabularNums?: boolean;
  /** Default on: the mark carries the status to a colourblind scan. Off for a count wearing a tone. */
  toneMark?: boolean;
  /** Off by default: a pill is one line. */
  wraps?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  const mark = toneMark ? toneToMark(tone) : undefined;
  const markSize = size === "lg" ? "md" : "sm";
  return (
    // `items-baseline`, mark `self-center`: the word sets the pill's baseline, never the svg's bottom
    // edge (badge.test.tsx).
    <span
      // A pill is one line; wider than its column, the caller gives it a line of its own.
      className={`inline-flex items-baseline rounded-full font-medium ${wraps ? "" : "whitespace-nowrap "}${
        mark ? "gap-1" : ""
      } ${sizeClass[size]} ${toneClass[tone]}${tabularNums ? " tabular-nums" : ""}${
        className ? ` ${className}` : ""
      }`}
    >
      {mark ? <StatusMark variant={mark} size={markSize} className="self-center" /> : null}
      {children}
    </span>
  );
}
