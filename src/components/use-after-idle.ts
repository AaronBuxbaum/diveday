"use client";

import { useEffect, useState } from "react";

export function useAfterIdle(fallbackMs: number): boolean {
  const [idle, setIdle] = useState(false);

  useEffect(() => {
    if (typeof requestIdleCallback === "function") {
      const handle = requestIdleCallback(() => setIdle(true));
      return () => cancelIdleCallback(handle);
    }
    const handle = setTimeout(() => setIdle(true), fallbackMs);
    return () => clearTimeout(handle);
  }, [fallbackMs]);

  return idle;
}
