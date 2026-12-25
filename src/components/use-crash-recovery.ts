"use client";

import { useEffect, useEffectEvent } from "react";
import { isStaleDeployError } from "@/lib/platform/stale-deploy-error";

const RELOADED_KEY = "diveday:stale-deploy-reloaded";
const RELOAD_LOOP_WINDOW_MS = 60_000;

/**
 * Reloads, once a minute at most, a tab older than the last deploy, whose crash a re-render only
 * repeats; every other crash goes to `report`. Answers which it was.
 */
export function useCrashRecovery(error: Error, report: (error: Error) => void): { stale: boolean } {
  const stale = isStaleDeployError(error);
  const onCrash = useEffectEvent(report);
  useEffect(() => {
    if (!stale) {
      onCrash(error);
      return;
    }
    try {
      const last = Number(window.sessionStorage.getItem(RELOADED_KEY));
      if (Date.now() - last < RELOAD_LOOP_WINDOW_MS) return;
      window.sessionStorage.setItem(RELOADED_KEY, String(Date.now()));
    } catch {
      return;
    }
    window.location.reload();
  }, [error, stale]);
  return { stale };
}
