"use client";

import { useCallback, useSyncExternalStore } from "react";

export function useDeadlinePassed(deadline: number): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const timer = setTimeout(onChange, Math.max(0, deadline - performance.now()));
      return () => clearTimeout(timer);
    },
    [deadline],
  );
  return useSyncExternalStore(
    subscribe,
    () => performance.now() >= deadline,
    () => false,
  );
}
