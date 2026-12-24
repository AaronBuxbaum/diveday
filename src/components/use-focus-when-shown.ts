"use client";

import { useEffect, useEffectEvent } from "react";

/**
 * Each time `shown` turns true, brings the region on screen and puts the cursor in its first
 * matching control. `onSettled` runs once the page will move no more, and may return its undoing.
 */
export function useFocusWhenShown({
  shown,
  region,
  control,
  block,
  onSettled,
}: {
  shown: boolean;
  region: () => HTMLElement | null | undefined;
  /** The selector of the controls the cursor may land in. */
  control: string;
  block: ScrollLogicalPosition;
  onSettled?: () => () => void;
}): void {
  const settle = useEffectEvent(() => {
    const target = region();
    if (!target) return;
    target.scrollIntoView({ block });
    target.querySelector<HTMLElement>(control)?.focus({ preventScroll: true });
    return onSettled?.();
  });
  useEffect(() => (shown ? settle() : undefined), [shown]);
}
