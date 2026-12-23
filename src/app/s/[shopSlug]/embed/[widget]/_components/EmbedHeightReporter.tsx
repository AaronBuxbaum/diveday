"use client";

import { useEffect } from "react";

/**
 * Tells the loader on the shop's site how tall this widget is, so the frame it sits in grows to fit
 * and never scrolls inside the page (Harbor — ADR 20260901-diveday-reimagined).
 */
export function EmbedHeightReporter({ empty = false }: { empty?: boolean }) {
  // allow-effects: over the limit when the rule was set
  useEffect(() => {
    if (window.parent === window) return;
    const report = () => {
      window.parent.postMessage(
        { type: "diveday:height", height: empty ? 0 : document.documentElement.scrollHeight },
        "*",
      );
    };
    report();
    if (empty) return;
    const observer = new ResizeObserver(report);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, [empty]);
  return null;
}
