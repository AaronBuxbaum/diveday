"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Saves `ms` after the last `saveSoon`, or at once with `saveNow`. **Flushed on the way out, never
 * canceled**: React runs the cleanup when Activity *hides* a page as well as when it unmounts one,
 * so a save still pending is written then.
 */
export function useDebouncedSave(save: () => void, ms: number) {
  const latest = useRef(save);
  latest.current = save;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const saveNow = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    latest.current();
  }, []);
  const saveSoon = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(saveNow, ms);
  }, [saveNow, ms]);

  useEffect(
    () => () => {
      if (timer.current) saveNow();
    },
    [saveNow],
  );

  return { saveSoon, saveNow };
}
