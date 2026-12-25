"use client";

import { useEffect } from "react";

type WakeLockSentinelLike = { release: () => Promise<void> };
type WakeLockLike = { request: (type: "screen") => Promise<WakeLockSentinelLike> };

/**
 * Holds the display awake while the page is showing, taking the lock again each time the tab comes
 * back, since a browser drops it on hide. A browser with no wake lock sleeps as its owner set it.
 */
export function useScreenAwake(): void {
  useEffect(() => {
    let lock: WakeLockSentinelLike | null = null;
    const wakeLock: WakeLockLike | undefined =
      "wakeLock" in navigator ? navigator.wakeLock : undefined;
    const hold = () => {
      if (!wakeLock || document.visibilityState !== "visible") return;
      void wakeLock
        .request("screen")
        .then((sentinel) => {
          lock = sentinel;
        })
        .catch(() => {
          lock = null;
        });
    };
    hold();
    document.addEventListener("visibilitychange", hold);
    return () => {
      document.removeEventListener("visibilitychange", hold);
      void lock?.release().catch(() => undefined);
    };
  }, []);
}
