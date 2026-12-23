"use client";

import { type ReactNode, useEffect, useRef } from "react";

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

  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    const card = ref.current;
    if (!card || typeof ResizeObserver === "undefined") return;
    const write = (observedHeight = card.getBoundingClientRect().height) => {
      const naturalHeight = Math.max(observedHeight, card.scrollHeight);
      const viewport = Math.min(
        window.innerHeight,
        window.visualViewport?.height ?? window.innerHeight,
      );
      // A panel taller than the usable viewport must not cover boarding targets or conceal the
      // count in a nested scroller. Leave the entire panel in ordinary page flow in that case (ADR
      // 20260907-in-your-hands, 19d).
      const rootSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      // One 3.5rem boat target plus its existing 1rem scroll clearance.
      const rowRoom = Math.max(44, rootSize * 4.5);
      // Desktop chrome still occupies the panel's resolved sticky inset.
      const pinnedTop = Math.max(0, Number.parseFloat(getComputedStyle(card).top) || 0);
      const flows = naturalHeight > viewport - pinnedTop - rowRoom;
      card.style.position = flows ? "static" : "";
      if (flows) card.setAttribute("data-roll-call-panel-flow", "true");
      else card.removeAttribute("data-roll-call-panel-flow");
    };
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      write(entry?.borderBoxSize?.[0]?.blockSize ?? card.getBoundingClientRect().height);
    });
    const resize = () => write();
    window.addEventListener("resize", resize);
    window.visualViewport?.addEventListener("resize", resize);
    observer.observe(card, { box: "border-box" });
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.visualViewport?.removeEventListener("resize", resize);
      card.style.removeProperty("position");
      card.removeAttribute("data-roll-call-panel-flow");
    };
  }, []);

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
