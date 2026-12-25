"use client";

import { useEffect, useState } from "react";

/**
 * Whether this browser meets `key` for the first time, noting that it has; null until the page is
 * hydrated. Blocked storage counts as a first time.
 */
export function useFirstTimeHere(key: string): boolean | null {
  const [first, setFirst] = useState<boolean | null>(null);
  useEffect(() => {
    let seen = false;
    try {
      seen = window.localStorage.getItem(key) === "1";
      if (!seen) window.localStorage.setItem(key, "1");
    } catch {
      seen = false;
    }
    setFirst(!seen);
  }, [key]);
  return first;
}
