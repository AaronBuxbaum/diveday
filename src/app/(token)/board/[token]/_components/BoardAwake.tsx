"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** How often the wall reads the day again. */
const REFRESH_MS = 60_000;

type WakeLockSentinelLike = { release: () => Promise<void> };
type WakeLockLike = { request: (type: "screen") => Promise<WakeLockSentinelLike> };

/**
 * Keeps a lobby screen on the board: the display awake while the page is
 * showing (`navigator.wakeLock`, taken again each time the tab comes back,
 * since a browser drops it on hide), and the day re-read every minute. A
 * browser with no wake lock still refreshes; the screen's own sleep setting
 * then wins, which is the owner's to change.
 */
export function BoardAwake() {
  const router = useRouter();
  useEffect(() => {
    let lock: WakeLockSentinelLike | null = null;
    const wakeLock = (navigator as Navigator & { wakeLock?: WakeLockLike }).wakeLock;
    const hold = () => {
      if (!wakeLock || document.visibilityState !== "visible") return;
      wakeLock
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
    const timer = window.setInterval(() => router.refresh(), REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", hold);
      void lock?.release().catch(() => undefined);
    };
  }, [router]);
  return null;
}
