"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

/** How often the wall reads the day again. */
const REFRESH_MS = 5 * 60_000;

/** Three missed refreshes: past this the wall says it is behind. */
export const STALE_AFTER_MS = 15 * 60_000;

type WakeLockSentinelLike = { release: () => Promise<void> };
type WakeLockLike = { request: (type: "screen") => Promise<WakeLockSentinelLike> };

/**
 * Keeps a lobby screen on the board: the display awake while the page is
 * showing (`navigator.wakeLock`, taken again each time the tab comes back,
 * since a browser drops it on hide), and the day re-read every minute. A
 * browser with no wake lock still refreshes; the screen's own sleep setting
 * then wins, which is the owner's to change.
 *
 * When no new read has landed for three minutes (the shop's wifi dropped, the
 * server is down), it says "Not updated since" the last one, so nobody at the
 * dock trusts a stage that may have moved. Timed on this screen from the last
 * render it received, so a server and a screen that disagree about the time
 * cannot make it speak.
 */
export function BoardAwake({
  renderedAt,
  stale,
}: {
  /** Changes with every server render: each refresh that lands. */
  renderedAt: number;
  /** "Not updated since 07:42", the time of this render in the shop's zone. */
  stale: string;
}) {
  const router = useRouter();
  const [behind, setBehind] = useState(false);
  useEffect(() => {
    // Read so a new render restarts the wait.
    void renderedAt;
    setBehind(false);
    const timer = window.setTimeout(() => setBehind(true), STALE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [renderedAt]);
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
  return behind ? (
    // diveday:allow-type-ramp: a lobby screen read from across the room
    <p className="bg-warning-tint px-4 py-3 text-center text-xl font-bold text-warning sm:text-2xl">
      {stale}
    </p>
  ) : null;
}
