"use client";

import { type RefObject, useCallback, useSyncExternalStore } from "react";

/** Follow one of the form's own inputs by name; `null` until it has a value. */
export function useFormValue(
  anchor: RefObject<HTMLInputElement | null>,
  name: string,
): string | null {
  const find = useCallback(() => {
    const input = anchor.current?.form?.elements.namedItem(name);
    return input instanceof HTMLInputElement ? input : null;
  }, [anchor, name]);
  const subscribe = useCallback(
    (onChange: () => void) => {
      const input = find();
      input?.addEventListener("input", onChange);
      input?.addEventListener("change", onChange);
      return () => {
        input?.removeEventListener("input", onChange);
        input?.removeEventListener("change", onChange);
      };
    },
    [find],
  );
  return useSyncExternalStore(
    subscribe,
    () => find()?.value || null,
    () => null,
  );
}
