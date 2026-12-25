"use client";

import { useEffect } from "react";

/** Calls `onMessage` with each message of this `type` the service worker posts to the page. */
export function useWorkerMessage(
  type: string,
  onMessage: (message: Readonly<Record<string, unknown>>) => void,
): void {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const listen = (event: MessageEvent) => {
      if (event.data?.type === type) onMessage(event.data);
    };
    navigator.serviceWorker.addEventListener("message", listen);
    return () => navigator.serviceWorker.removeEventListener("message", listen);
  }, [type, onMessage]);
}
