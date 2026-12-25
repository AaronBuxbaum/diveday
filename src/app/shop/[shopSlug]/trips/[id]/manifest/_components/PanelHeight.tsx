"use client";

import { type ReactNode, useRef } from "react";
import { useFlowsWhenTall } from "@/components/use-flows-when-tall";

/**
 * The pinned count card, or a card in ordinary page flow while it is too tall to leave room for a
 * boat target under it. It renders the `<section>` directly because a wrapper breaks sticky
 * positioning.
 */
export function PanelHeight({
  labelledBy,
  className,
  children,
}: {
  labelledBy: string;
  className: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLElement>(null);
  useFlowsWhenTall(ref);

  return (
    <section
      ref={ref}
      aria-labelledby={labelledBy}
      className={className}
      // The touch cue's line sits just under this card:
      // `ROLL_CALL_PANEL_ATTRIBUTE`, which `PanelHeight.test.tsx` ties to this.
      data-roll-call-panel=""
    >
      {children}
    </section>
  );
}
