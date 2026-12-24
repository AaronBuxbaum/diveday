"use client";

import { useEffect, useRef } from "react";

/** Runs when the page is hidden, closed or navigated away from inside the app. */
export function useLeaving(leave: () => void): void {
  const latest = useRef(leave);
  latest.current = leave;
  const mounted = useRef(false);
  useEffect(() => {
    const gone = () => latest.current();
    const hidden = () => {
      if (document.visibilityState === "hidden") latest.current();
    };
    mounted.current = true;
    window.addEventListener("pagehide", gone);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      mounted.current = false;
      window.removeEventListener("pagehide", gone);
      document.removeEventListener("visibilitychange", hidden);
      setTimeout(() => {
        if (!mounted.current) latest.current();
      }, 0);
    };
  }, []);
}
