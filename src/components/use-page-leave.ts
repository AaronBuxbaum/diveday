"use client";

import { useEffect, useEffectEvent } from "react";

/**
 * Calls `onLeave` when the tab is hidden, the only event every browser reliably fires before it
 * goes away, and on `pagehide`, the bfcache path Safari takes instead. One leave can call it twice.
 */
export function usePageLeave(onLeave: () => void): void {
  const leave = useEffectEvent(onLeave);
  useEffect(() => {
    const listeners = new AbortController();
    const { signal } = listeners;
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") leave();
    };
    document.addEventListener("visibilitychange", onVisibilityChange, { signal });
    window.addEventListener("pagehide", () => leave(), { signal });
    return () => listeners.abort();
  }, []);
}
