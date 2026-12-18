"use client";

import { useCallback, useEffect, useRef } from "react";

export function useDebouncedCall(ms: number) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  const call = useCallback(
    (run: () => void) => {
      clearTimeout(timer.current);
      timer.current = setTimeout(run, ms);
    },
    [ms],
  );
  useEffect(() => cancel, [cancel]);
  return { call, cancel };
}
