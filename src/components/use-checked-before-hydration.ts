"use client";

import { type RefObject, useEffect } from "react";

/**
 * Hands over the radios already checked inside `ref`, value by field name: a reader may answer
 * before the page is hydrated. A new `onChecked` reads them again, so memoize it.
 */
export function useCheckedBeforeHydration(
  ref: RefObject<HTMLElement | null>,
  onChecked: (checked: ReadonlyMap<string, string>) => void,
): void {
  useEffect(() => {
    if (!ref.current) return;
    const radios = ref.current.querySelectorAll<HTMLInputElement>('input[type="radio"]:checked');
    onChecked(new Map(Array.from(radios, (radio) => [radio.name, radio.value])));
  }, [ref, onChecked]);
}
