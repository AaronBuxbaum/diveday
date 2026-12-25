"use client";

import { type RefObject, useCallback, useSyncExternalStore } from "react";

/**
 * What `read` makes of the form around `anchor`, kept current as its fields change; null before
 * there is a form to read. `read` answers a primitive, so an unchanged answer draws nothing.
 */
export function useFormReading<Reading extends string | number | boolean>(
  anchor: RefObject<HTMLElement | null>,
  read: (data: FormData) => Reading | null,
): Reading | null {
  const subscribe = useCallback(
    (changed: () => void) => {
      const form = anchor.current?.closest("form");
      form?.addEventListener("input", changed);
      form?.addEventListener("change", changed);
      return () => {
        form?.removeEventListener("input", changed);
        form?.removeEventListener("change", changed);
      };
    },
    [anchor],
  );
  return useSyncExternalStore(
    subscribe,
    () => {
      const form = anchor.current?.closest("form");
      return form ? read(new FormData(form)) : null;
    },
    () => null,
  );
}
