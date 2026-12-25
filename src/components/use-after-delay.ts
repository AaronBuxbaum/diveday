"use client";

import { useEffect, useEffectEvent } from "react";

export function useAfterDelay(waiting: boolean | number, delayMs: number, run: () => void): void {
  const onElapsed = useEffectEvent(run);
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => onElapsed(), delayMs);
    return () => clearTimeout(timer);
  }, [waiting, delayMs]);
}
