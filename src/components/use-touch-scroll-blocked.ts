"use client";

import { useEffect } from "react";

/** While `blocked`, a finger moving on the page does not scroll it. */
export function useTouchScrollBlocked(blocked: boolean): void {
  useEffect(() => {
    if (!blocked) return;
    const prevent = (event: TouchEvent) => event.preventDefault();
    // Non-passive, or the browser ignores the cancel.
    document.addEventListener("touchmove", prevent, { passive: false });
    return () => document.removeEventListener("touchmove", prevent);
  }, [blocked]);
}
