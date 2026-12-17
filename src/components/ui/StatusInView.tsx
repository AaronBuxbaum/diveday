"use client";

import { useEffect, useRef } from "react";
import { SCROLL_SETTLED_ATTRIBUTE } from "@/components/PreserveFormScroll";

/**
 * Brings a form's outcome into view when it lands off-screen after `PreserveFormScroll` restores
 * the position. Moves only when it must (`block: "nearest"`), never steals focus, and stays out of
 * a `danger` refusal, whose `FieldErrorFocus` scrolls the field instead.
 */
export function StatusInView() {
  const ref = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    const status = ref.current?.previousElementSibling;
    if (!(status instanceof HTMLElement)) return;

    // Waits for `PreserveFormScroll`'s `SCROLL_SETTLED_ATTRIBUTE` and for `checkVisibility()`: inside
    // a just-opened `<details>` (`content-visibility: hidden`) the rect is all zeros. Bounded.
    let frame = 0;
    let framesWaited = 0;
    let lastY = Number.NaN;
    let stillFrames = 0;
    const revealOnceRendered = () => {
      const settled = document.documentElement.hasAttribute(SCROLL_SETTLED_ATTRIBUTE);
      const rendered =
        typeof status.checkVisibility === "function" ? status.checkVisibility() : true;
      // And two still frames: several things scroll the page at once.
      stillFrames = window.scrollY === lastY ? stillFrames + 1 : 0;
      lastY = window.scrollY;
      if ((!settled || !rendered || stillFrames < 2) && framesWaited < 60) {
        framesWaited += 1;
        frame = window.requestAnimationFrame(revealOnceRendered);
        return;
      }
      const box = status.getBoundingClientRect();
      // The usable viewport starts below the sticky bar, as `globals.css` names it.
      const padding = Number.parseFloat(
        getComputedStyle(document.documentElement).scrollPaddingTop,
      );
      const top = Number.isFinite(padding) && padding > 0 ? padding : 0;
      const bottom = document.documentElement.clientHeight;
      if (box.top >= top && box.bottom <= bottom) return;

      status.scrollIntoView({ behavior: "smooth", block: "nearest" });
    };
    frame = window.requestAnimationFrame(revealOnceRendered);
    return () => window.cancelAnimationFrame(frame);
  }, []);

  // A sibling, so the status's flex row never holds it.
  return <span ref={ref} hidden />;
}
