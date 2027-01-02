"use client";

import { useEffect, useEffectEvent } from "react";
import { listenForRevisions } from "@/components/live-revisions";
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
 * Calls `onChange` when a departure's revision moves. `live` hears it at once; `asks` is the backup, every five
 * seconds whether or not anything is heard live, and once a minute while hidden, where the copy saved on the device
 * still depends on it. A change heard live counts as seen only once an ask confirms it, so a re-read lost on a weak
 * signal happens again. The first answer is the starting point; a failed ask keeps the last one.
 */
export function useRevisionChanges(
  { asks, live }: { asks: string; live: string },
  onChange: () => void,
): void {
  const moved = useEffectEvent(onChange);
  useEffect(() => {
    let seen: number | null = null;
    let told = 0;
    let askedAt = 0;
    let asking = false;
    let gone = false;
    const heard = (revision: number) => {
      if (revision <= Math.max(told, seen ?? 0)) return;
      told = revision;
      moved();
    };
    const ask = async () => {
      if (asking || !navigator.onLine) return;
      asking = true;
      askedAt = performance.now();
      const wasListening = listener.listening;
      const revision = await readRevision(asks).catch(() => null);
      asking = false;
      if (gone || revision === null || revision === seen) return;
      const last = seen;
      seen = revision;
      if (last === null && told === 0) return;
      moved();
      if (wasListening && last !== null && revision > Math.max(told, last)) listener.drop();
    };
    const listener = listenForRevisions(live, { listening: ask, revision: heard });
    const back = () => {
      listener.retryNow();
      void ask();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") back();
    };
    const due = () =>
      document.visibilityState === "hidden" ? HIDDEN_REVISION_POLL_MS : REVISION_POLL_MS;
    void ask();
    const timer = setInterval(() => {
      if (performance.now() - askedAt > due() - REVISION_POLL_MS) void ask();
    }, REVISION_POLL_MS);
    window.addEventListener("online", back);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      gone = true;
      listener.stop();
      clearInterval(timer);
      window.removeEventListener("online", back);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [asks, live]);
}
