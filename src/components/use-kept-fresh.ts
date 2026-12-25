"use client";

import { useEffect, useEffectEvent, useRef } from "react";
import { nowMs } from "@/lib/time/clock";

/**
 * Runs `refresh` as the app opens, every `everyMs` while it is on screen, and when the reader or the
 * signal returns unless one finished within `leastGapMs`. Never offline, and never two at once.
 * `refresh` answers when it finished, or null when it did not.
 */
export function useKeptFresh(
  refresh: (opening: boolean) => Promise<number | null>,
  { everyMs, leastGapMs }: { everyMs: number; leastGapMs: number },
): void {
  const inFlight = useRef(false);
  // Wall clock on purpose: a monotonic clock stops while a phone sleeps.
  const lastFinishedAt = useRef<number | null>(null);
  const run = useEffectEvent((opening: boolean) => {
    if (!navigator.onLine || inFlight.current) return;
    inFlight.current = true;
    void refresh(opening)
      .catch(() => null)
      .then((finishedAt) => {
        lastFinishedAt.current = finishedAt ?? lastFinishedAt.current;
        inFlight.current = false;
      });
  });
  useEffect(() => {
    run(true);
    const runUnlessRecent = () => {
      const elapsed = lastFinishedAt.current === null ? -1 : nowMs() - lastFinishedAt.current;
      if (elapsed < 0 || elapsed >= leastGapMs) run(false);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") runUnlessRecent();
    };
    // A hidden tab waits: becoming visible again starts a run of its own.
    const interval = setInterval(() => {
      if (document.visibilityState !== "hidden") run(false);
    }, everyMs);
    window.addEventListener("online", runUnlessRecent);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", runUnlessRecent);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
    };
  }, [everyMs, leastGapMs]);
}
