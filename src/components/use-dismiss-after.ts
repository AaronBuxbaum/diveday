"use client";

import { useCallback, useEffect, useRef, useState } from "react";

export function useDismissAfter<T>(resting: T, ms: number) {
  const [value, setValue] = useState(resting);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restingRef = useRef(resting);
  restingRef.current = resting;

  useEffect(() => () => clearTimeout(timer.current), []);

  const flash = useCallback(
    (next: T) => {
      setValue(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setValue(restingRef.current), ms);
    },
    [ms],
  );

  return [value, setValue, flash] as const;
}
