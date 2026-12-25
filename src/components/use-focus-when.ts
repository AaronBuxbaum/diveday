"use client";

import { type RefObject, useEffect } from "react";

/**
 * Moves focus to `target` each time `reason` becomes a new truthy value: an editor that just opened,
 * the button to return to once its answer arrived. The page does not scroll.
 */
export function useFocusWhen(target: RefObject<HTMLElement | null>, reason: unknown): void {
  useEffect(() => {
    if (reason) target.current?.focus({ preventScroll: true });
  }, [target, reason]);
}
