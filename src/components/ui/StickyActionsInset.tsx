"use client";

import { useEffect, useRef } from "react";

const HEIGHT_VAR = "--sticky-actions-h";

/**
 * Writes the sticky Save bar's live height to `--sticky-actions-h`, so `globals.css` insets the
 * scrollport and a tabbed-to field lands above the bar as it wraps. A `hidden` span measures its
 * parent, taking no flex gap. One bar per page.
 */
export function StickyActionsInset() {
  const probe = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const bar = probe.current?.parentElement;
    if (!bar) return;
    const root = document.documentElement;
    const write = () => {
      root.style.setProperty(HEIGHT_VAR, `${bar.getBoundingClientRect().height}px`);
    };
    write();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(write);
    observer?.observe(bar);
    return () => {
      observer?.disconnect();
      root.style.removeProperty(HEIGHT_VAR);
    };
  }, []);
  return <span ref={probe} hidden />;
}
