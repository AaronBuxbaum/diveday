"use client";

import { useEffect } from "react";

/**
 * Calls `refresh` every `everyMs` and each time the page comes back into view, and `onReconnect` when
 * signal returns. Neither runs while the device is offline.
 */
export function useRefreshWhileOnline({
  everyMs,
  refresh,
  onReconnect,
}: {
  everyMs: number;
  refresh: () => void;
  onReconnect: () => void;
}): void {
  useEffect(() => {
    const onOnline = () => {
      if (navigator.onLine) onReconnect();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && navigator.onLine) refresh();
    };
    const interval = setInterval(() => {
      if (navigator.onLine) refresh();
    }, everyMs);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      clearInterval(interval);
    };
  }, [everyMs, refresh, onReconnect]);
}
