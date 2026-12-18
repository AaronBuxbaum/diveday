"use client";

import { useEffect, useRef } from "react";

export function useInterval(tick: () => void, ms: number | null) {
  const latest = useRef(tick);
  latest.current = tick;

  useEffect(() => {
    if (ms === null) return;
    const timer = setInterval(() => latest.current(), ms);
    return () => clearInterval(timer);
  }, [ms]);
}
