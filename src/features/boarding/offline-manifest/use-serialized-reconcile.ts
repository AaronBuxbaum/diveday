import { useCallback, useRef } from "react";

/**
 * One sync at a time, at most one waiting. The pass lets go in the same step that finds nothing queued,
 * with no await between, so an ask finds a running pass or none.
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
        const askedAgain = () => reconcileQueued.current;
        do {
          reconcileQueued.current = false;
          await reconcileOnce();
        } while (askedAgain());
      } finally {
        reconcileInFlight.current = null;
      }
    })();
    reconcileInFlight.current = run;
    await run;
  }, [reconcileOnce]);
}
