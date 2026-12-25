"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";

type TouchDrag = {
  onPress: (x: number, y: number) => void;
  /** True claims the move, so the browser does not scroll with it. */
  onMove: (x: number, y: number) => boolean;
  onLift: (x: number, target: EventTarget | null) => void;
  onCancel: () => void;
};

/**
 * A finger is read from touch events, not pointer events: the browser takes a touch for a scroll
 * as soon as it leans up or down and cancels its pointer. React binds `touchmove` passively, where
 * a move cannot be claimed.
 */
export function useTouchDrag(ref: RefObject<HTMLElement | null>, drag: TouchDrag): void {
  const onStart = useEffectEvent((event: TouchEvent) => {
    const touch = event.touches[0];
    if (event.touches.length > 1 || !touch) return drag.onCancel();
    drag.onPress(touch.clientX, touch.clientY);
  });
  const onMove = useEffectEvent((event: TouchEvent) => {
    const touch = event.touches[0];
    if (!touch || event.touches.length > 1) return drag.onCancel();
    if (drag.onMove(touch.clientX, touch.clientY)) event.preventDefault();
  });
  const onEnd = useEffectEvent((event: TouchEvent) => {
    const touch = event.changedTouches[0];
    if (touch) drag.onLift(touch.clientX, event.target);
    else drag.onCancel();
  });
  const onCancel = useEffectEvent(() => drag.onCancel());

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    root.addEventListener("touchstart", (event) => onStart(event), { passive: true, signal });
    root.addEventListener("touchmove", (event) => onMove(event), { passive: false, signal });
    root.addEventListener("touchend", (event) => onEnd(event), { signal });
    root.addEventListener("touchcancel", () => onCancel(), { signal });
    return () => listeners.abort();
  }, [ref]);
}
