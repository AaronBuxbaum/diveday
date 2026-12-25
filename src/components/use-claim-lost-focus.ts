"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";

/**
 * Focuses `ref` as it appears, but only while focus sits on the body: the control that had it has
 * gone, or a fragment landing missed its target while React still held it in hidden staging. A
 * reader already on another control keeps it.
 */
export function useClaimLostFocus(
  ref: RefObject<HTMLElement | null>,
  { onlyAtHash, preventScroll = false }: { onlyAtHash?: string; preventScroll?: boolean } = {},
): void {
  const claim = useEffectEvent(() => {
    if (onlyAtHash !== undefined && window.location.hash !== onlyAtHash) return;
    if (document.activeElement === document.body) ref.current?.focus({ preventScroll });
  });
  useEffect(() => claim(), []);
}
