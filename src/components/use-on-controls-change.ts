"use client";

import { type RefObject, useEffect } from "react";

/** Calls `onChange` at once, and whenever elements come or go inside `ref`. Memoize it. */
export function useOnControlsChange(
  ref: RefObject<HTMLElement | null>,
  onChange: () => void,
): void {
  useEffect(() => {
    onChange();
    const observer = new MutationObserver(onChange);
    if (ref.current) observer.observe(ref.current, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [ref, onChange]);
}
