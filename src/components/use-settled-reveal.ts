"use client";

import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

const HAND = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/**
 * Keeps the current row of a scrolling box in sight while the page settles, until a reader touches
 * the box. Answers whether the first reveal for this row has run.
 */
export function useSettledReveal(
  scrollerRef: RefObject<HTMLElement | null>,
  currentId: string | null,
  revealRow: (scroller: HTMLElement, options: { recentre: boolean }) => void,
): boolean {
  const touchedRef = useRef(false);
  const [settledFor, setSettledFor] = useState<string | null | undefined>(undefined);
  // Until a reader touches the box, every reveal recentres from scratch rather
  // than leaving an in-sight row where an earlier reveal put it. That makes the
  // box's place a function of the layout alone: Chromium's full-page screenshot
  // resets the box mid-shot and fires a resize, and the reveal answering it
  // then lands exactly where the box already was, instead of a row away
  // (`settings-dive-site-import` and `settings-export-file-grid`).
  const reveal = useEffectEvent(() => {
    if (currentId && scrollerRef.current)
      revealRow(scrollerRef.current, { recentre: !touchedRef.current });
  });
  useEffect(() => {
    const onResize = () => reveal();
    reveal();
    setSettledFor(currentId);
    window.addEventListener("resize", onResize);
    // The first reveal measures a page that is still settling: a logo, a font or a late banner
    // moves the rows after it, and the current one then sits in the box's bottom fade or off its
    // edge (a flaky `settings-findability` on CI). Observe the box too: late chrome can shrink its
    // CSS maximum without changing the list's dimensions.
    const scroller = scrollerRef.current;
    let handled = false;
    const markHandled = () => {
      handled = true;
      touchedRef.current = true;
    };
    const resettle = () => {
      if (!handled) reveal();
    };
    for (const type of HAND) scroller?.addEventListener(type, markHandled, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resettle);
    if (scroller) observer?.observe(scroller);
    if (scroller?.firstElementChild) observer?.observe(scroller.firstElementChild);
    window.addEventListener("load", resettle);
    return () => {
      window.removeEventListener("resize", onResize);
      window.removeEventListener("load", resettle);
      for (const type of HAND) scroller?.removeEventListener(type, markHandled);
      observer?.disconnect();
    };
  }, [currentId, scrollerRef]);
  return settledFor === currentId;
}
