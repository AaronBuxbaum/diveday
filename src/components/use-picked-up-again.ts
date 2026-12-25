"use client";

import { useEffect, useEffectEvent } from "react";

export function usePickedUpAgain(
  listening: boolean,
  { onReturn, onSignal }: { onReturn: () => void; onSignal: () => void },
): void {
  const returned = useEffectEvent(onReturn);
  const reconnected = useEffectEvent(onSignal);
  useEffect(() => {
    if (!listening) return;
    const listeners = new AbortController();
    const { signal } = listeners;
    window.addEventListener("focus", () => returned(), { signal });
    window.addEventListener("online", () => reconnected(), { signal });
    document.addEventListener(
      "visibilitychange",
      () => {
        if (document.visibilityState === "visible") returned();
      },
      { signal },
    );
    return () => listeners.abort();
  }, [listening]);
}
