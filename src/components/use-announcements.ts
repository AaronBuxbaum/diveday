"use client";

import { useEffect, useEffectEvent } from "react";

export function useAnnouncements<Args extends unknown[]>(
  subscribe: ((listener: (...args: Args) => void) => () => void) | null,
  onChange: (...args: Args) => void,
): void {
  const heard = useEffectEvent(onChange);
  useEffect(() => subscribe?.((...args) => heard(...args)), [subscribe]);
}
