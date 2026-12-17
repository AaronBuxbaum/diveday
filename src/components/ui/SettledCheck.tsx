"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { SETTLED_MARK_GAP, SETTLED_MARK_SIZE } from "./settled-mark";

/**
 * The drawn mark a thing wears once settled (ADR 20260827-clearwater-surface-language). The label
 * always renders: colour and shape never carry a state alone. `settle-in` plays only on a
 * client-side false-to-true transition, never on first paint. `children` join the label beside the
 * mark, so a wrapped fact starts under the label.
 */
export function SettledCheck({
  settled,
  label,
  labelClassName = "",
  className = "",
  children,
}: {
  settled: boolean;
  label: string;
  labelClassName?: string;
  className?: string;
  children?: ReactNode;
}) {
  // `null` until the first effect, which tells "mounted true" from "just became true".
  const previous = useRef<boolean | null>(null);
  const [settling, setSettling] = useState(false);

  useEffect(() => {
    const firstPaint = previous.current === null;
    const rose = previous.current === false && settled;
    previous.current = settled;
    if (firstPaint) return;
    if (rose) setSettling(true);
    // Settled and unsettled within the animation: stop it, since `onAnimationEnd` will not.
    else if (!settled) setSettling(false);
  }, [settled]);

  const mark = (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      onAnimationEnd={() => setSettling(false)}
      className={`${SETTLED_MARK_SIZE} shrink-0 ${settled ? "text-success" : "text-muted"} ${
        settling && settled ? "settle-in" : ""
      }`.trim()}
    >
      <circle cx="12" cy="12" r="9" />
      {settled ? <path d="m8.2 12.3 2.6 2.6 5-5.4" /> : null}
    </svg>
  );
  const word = <span className={labelClassName || undefined}>{label}</span>;

  if (children == null) {
    return (
      <span className={`inline-flex items-center ${SETTLED_MARK_GAP} ${className}`.trim()}>
        {mark}
        {word}
      </span>
    );
  }
  return (
    // The mark stands in a one-line box, so it centres on the first line.
    <span className={`flex items-start ${SETTLED_MARK_GAP} ${className}`.trim()}>
      <span className="flex h-lh shrink-0 items-center">{mark}</span>
      <span className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
        {word}
        {children}
      </span>
    </span>
  );
}
