"use client";

import { useEffect, useEffectEvent } from "react";

/**
 * Fetches a module after the page is up and hands it over unless the component has gone. `load`
 * answers null to fetch nothing; a refused fetch, or a module that throws, is dropped, so only
 * code the page can do without comes this way.
 */
export function useDeferredImport<T>(
  load: () => Promise<T> | null,
  onLoaded: (module: T) => void,
): void {
  const start = useEffectEvent(load);
  const loaded = useEffectEvent(onLoaded);
  useEffect(() => {
    let mounted = true;
    void start()
      ?.then((module) => {
        if (mounted) loaded(module);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);
}
