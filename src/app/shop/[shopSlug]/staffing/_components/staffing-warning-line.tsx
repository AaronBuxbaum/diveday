import type { ReactNode } from "react";
import { DiveDayIcon } from "@/components/DiveDayIcon";

/**
 * The glyph and the gap beside it, per type size: the chips' `text-xs`, the phone list's `text-sm`.
 */
const WARNING_LINE_SIZE = {
  xs: { gap: "gap-1", glyph: "size-3" },
  sm: { gap: "gap-1.5", glyph: "size-3.5" },
} as const;

/** **The week's one warning line**: the glyph, then the words, in the warning ink. */
export function WarningLine({
  size,
  className = "",
  children,
}: {
  size: keyof typeof WARNING_LINE_SIZE;
  /** The line's place among its siblings (a margin), never its geometry. */
  className?: string;
  children: ReactNode;
}) {
  const { gap, glyph } = WARNING_LINE_SIZE[size];
  return (
    <span
      className={`flex items-start ${gap} font-semibold text-warning-strong ${className}`.trim()}
    >
      <span className="flex h-lh shrink-0 items-center">
        <DiveDayIcon name="warning" className={glyph} />
      </span>
      <span>{children}</span>
    </span>
  );
}
