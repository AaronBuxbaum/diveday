"use client";

import { type RefObject, useEffect } from "react";

type BoxSizedEntry = { borderBoxSize?: readonly ResizeObserverSize[] };

/**
 * Takes a sticky roll-call panel out of its pin while it is too tall to leave one boat target of
 * the page under it, and marks it `data-roll-call-panel-flow`.
 */
export function useFlowsWhenTall(ref: RefObject<HTMLElement | null>): void {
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
      const entry: BoxSizedEntry | undefined = entries[entries.length - 1];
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
  }, [ref]);
}
