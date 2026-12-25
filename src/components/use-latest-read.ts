"use client";

import { useEffect } from "react";

/** Calls `again` on every reconnect. */
export function onReconnect(again: () => void): () => void {
  window.addEventListener("online", again);
  return () => window.removeEventListener("online", again);
}

/**
 * Reads as it appears, when `read` changes, and each time `subscribe` says the source moved. A run's
 * signal aborts once a newer run starts or the reader leaves. A null `read` reads nothing.
 */
export function useLatestRead(
  read: ((overtaken: AbortSignal, first: boolean) => void) | null,
  subscribe?: (again: () => void) => () => void,
): void {
  useEffect(() => {
    if (!read) return;
    let run = new AbortController();
    const start = (first: boolean) => {
      run.abort();
      run = new AbortController();
      read(run.signal, first);
    };
    start(true);
    const unsubscribe = subscribe?.(() => start(false));
    return () => {
      run.abort();
      unsubscribe?.();
    };
  }, [read, subscribe]);
}
