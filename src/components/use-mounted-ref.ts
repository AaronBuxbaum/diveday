"use client";

import { type RefObject, useEffect, useRef } from "react";

/**
 * True while the component is on the page: what a long-running task asks before it writes its result
 * or starts its next step, so leaving the page ends it.
 */
export function useMountedRef(): RefObject<boolean> {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}
