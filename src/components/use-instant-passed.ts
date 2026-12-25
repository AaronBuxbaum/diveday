"use client";

import { useCallback, useSyncExternalStore } from "react";
import { nowMs } from "@/lib/time/clock";

const LONGEST_TIMER_MS = 2_147_483_647;

/** Whether the clock has reached `instant`, drawn again at the moment it does. */
export function useInstantPassed(instant: number): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const wait = () => {
        const remaining = instant - nowMs();
        if (!Number.isFinite(remaining)) return;
        if (remaining <= 0) onChange();
        else timer = setTimeout(wait, Math.min(remaining, LONGEST_TIMER_MS));
      };
      wait();
      return () => clearTimeout(timer);
    },
    [instant],
  );
  return useSyncExternalStore(
    subscribe,
    () => instant <= nowMs(),
    () => false,
  );
}
