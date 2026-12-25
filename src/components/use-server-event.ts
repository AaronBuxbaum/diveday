"use client";

import { useEffect } from "react";

export function useServerEvent(url: string, name: string, onEvent: () => void): void {
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const source = new EventSource(url);
    source.addEventListener(name, onEvent);
    return () => {
      source.removeEventListener(name, onEvent);
      source.close();
    };
  }, [url, name, onEvent]);
}
