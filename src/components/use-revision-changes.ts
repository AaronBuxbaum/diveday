"use client";

import { useEffect, useEffectEvent } from "react";
import { fieldOf } from "@/lib/platform/unknown-value";

export const REVISION_POLL_MS = 5_000;
export const HIDDEN_REVISION_POLL_MS = 60_000;
const REVISION_TIMEOUT_MS = 10_000;

async function readRevision(url: string): Promise<number | null> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.timeout(REVISION_TIMEOUT_MS),
  });
  if (!response.ok || response.redirected) return null;
  const revision = fieldOf(await response.json(), "revision");
  return typeof revision === "number" ? revision : null;
}

/**
 * Calls `onChange` when the number at `url` moves, asking every five seconds while the page is on screen and has
 * signal. Hidden it still asks, once a minute: the copy saved on the device is refreshed by what this hears. The
 * first answer is the starting point; a failed ask keeps the last one, so a change made meanwhile is still noticed.
 */
export function useRevisionChanges(url: string, onChange: () => void): void {
  const moved = useEffectEvent(onChange);
  useEffect(() => {
    let seen: number | null = null;
    let askedAt = 0;
    let asking = false;
    let gone = false;
    const ask = async () => {
      if (asking || !navigator.onLine) return;
      asking = true;
      askedAt = performance.now();
      const revision = await readRevision(url).catch(() => null);
      asking = false;
      if (gone || revision === null) return;
      const last = seen;
      seen = revision;
      if (last !== null && last !== revision) moved();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void ask();
    };
    void ask();
    const timer = setInterval(() => {
      const due = document.visibilityState === "hidden" ? HIDDEN_REVISION_POLL_MS : 0;
      if (performance.now() - askedAt > due - REVISION_POLL_MS) void ask();
    }, REVISION_POLL_MS);
    window.addEventListener("online", ask);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      gone = true;
      clearInterval(timer);
      window.removeEventListener("online", ask);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [url]);
}
