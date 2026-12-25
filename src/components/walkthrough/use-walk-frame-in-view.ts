"use client";

import { type RefObject, useEffect, useState } from "react";
import type { WalkBeat } from "./walk-list";

/**
 * Whether a third of the beat's own screen is in view, not the whole tall list: a reader who has
 * scrolled to the controls has not yet reached the screen.
 */
export function useWalkFrameInView(
  rootRef: RefObject<HTMLElement | null>,
  beat: WalkBeat | undefined,
): boolean {
  const [inView, setInView] = useState(false);
  useEffect(() => {
    const root = rootRef.current;
    const frame = beat
      ? root?.querySelector(`[data-walk-step="${beat.step}"] [data-walk-frame="${beat.frame}"]`)
      : null;
    const target = frame ?? root;
    if (!target) return;
    const watcher = new IntersectionObserver(
      ([entry]) => setInView(entry?.isIntersecting ?? false),
      { threshold: 0.3 },
    );
    watcher.observe(target);
    return () => watcher.disconnect();
  }, [rootRef, beat]);
  return inView;
}
