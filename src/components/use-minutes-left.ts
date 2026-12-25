"use client";

import { useEffect, useEffectEvent, useState } from "react";
import { MINUTE_MS, nowMs } from "@/lib/time/clock";

const TICK_MS = 15_000;

/**
 * Whole minutes left of `msLeft`, counted from the page's own arrival and never the phone's clock;
 * null until the page is hydrated. `onRunOut` is called once, when a count that had time left ends.
 */
export function useMinutesLeft(msLeft: number, onRunOut: () => void): number | null {
  const [minutes, setMinutes] = useState<number | null>(null);
  const runOut = useEffectEvent(onRunOut);
  useEffect(() => {
    const deadline = nowMs() + msLeft;
    let over = false;
    const tick = () => {
      const left = Math.ceil((deadline - nowMs()) / MINUTE_MS);
      if (left <= 0 && msLeft > 0 && !over) {
        over = true;
        runOut();
      }
      setMinutes(Math.max(left, 0));
    };
    tick();
    const every = setInterval(tick, TICK_MS);
    return () => clearInterval(every);
  }, [msLeft]);
  return minutes;
}
