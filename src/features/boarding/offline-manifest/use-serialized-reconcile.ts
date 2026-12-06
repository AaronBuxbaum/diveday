import { useCallback, useRef } from "react";

/**
 * **One sync at a time, at most one waiting** (captain review S2). The pass
 * lets go in the same step that finds nothing queued, with no await between
 * them: an ask can only find a pass still running, which takes it, or none,
 * and starts one (re-review N10).
 */
export function useSerializedReconcile(reconcileOnce: () => Promise<void>) {
  const reconcileInFlight = useRef<Promise<void> | null>(null);
  const reconcileQueued = useRef(false);
  return useCallback(async () => {
    if (reconcileInFlight.current) {
      reconcileQueued.current = true;
      return reconcileInFlight.current;
    }
    const run = (async () => {
      try {
        do {
          reconcileQueued.current = false;
          await reconcileOnce();
        } while (reconcileQueued.current);
      } finally {
        reconcileInFlight.current = null;
      }
    })();
    reconcileInFlight.current = run;
    await run;
  }, [reconcileOnce]);
}
