"use client";

import { useEffect, useEffectEvent } from "react";

export function useWindowEvent(type: string, onEvent: (event: Event) => void): void {
  const listener = useEffectEvent(onEvent);
  useEffect(() => {
    const listen = (event: Event) => listener(event);
    window.addEventListener(type, listen);
    return () => window.removeEventListener(type, listen);
  }, [type]);
}
