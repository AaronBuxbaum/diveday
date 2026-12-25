"use client";

import { useEffect, useEffectEvent } from "react";

/** Hears a store's own change notices while `subscribe` is given; the newest `onChange` answers. */
export function useAnnouncements<Args extends unknown[]>(
  subscribe: ((listener: (...args: Args) => void) => () => void) | null,
  onChange: (...args: Args) => void,
): void {
  const heard = useEffectEvent(onChange);
  useEffect(() => subscribe?.((...args) => heard(...args)), [subscribe]);
}
