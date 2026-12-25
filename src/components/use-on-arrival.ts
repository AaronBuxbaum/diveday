"use client";

import { useEffect, useEffectEvent } from "react";

/** Runs `onArrive` once, when the component is first on screen in the browser. Never on the server. */
export function useOnArrival(onArrive: () => void): void {
  const arrive = useEffectEvent(onArrive);
  useEffect(() => {
    arrive();
  }, []);
}
