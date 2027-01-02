"use client";

import { useEffect } from "react";
import { isRecord } from "@/lib/platform/unknown-value";

export function useWorkerMessage(
  type: string,
  onMessage: (message: Readonly<Record<string, unknown>>) => void,
): void {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const listen = (event: MessageEvent) => {
      const message: unknown = event.data;
      if (isRecord(message) && message.type === type) onMessage(message);
    };
    navigator.serviceWorker.addEventListener("message", listen);
    return () => navigator.serviceWorker.removeEventListener("message", listen);
  }, [type, onMessage]);
}
