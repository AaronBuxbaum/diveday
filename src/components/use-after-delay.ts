"use client";

import { useEffect, useEffectEvent } from "react";

/** Runs once, `delayMs` after `waiting` turns true; turning false or unmounting first cancels it. */
export function useAfterDelay(waiting: boolean, delayMs: number, run: () => void): void {
  const onElapsed = useEffectEvent(run);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => onElapsed(), delayMs);
    return () => clearTimeout(timer);
  }, [waiting, delayMs]);
}
