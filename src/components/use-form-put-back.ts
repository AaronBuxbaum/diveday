"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";

/**
 * Hands the form at or inside `container` to `putBack` once it is on screen, and again for each new
 * `source`: the draft or the refused submission whose values go back into its boxes. A null
 * `source` puts nothing back.
 */
export function useFormPutBack<Source>(
  container: RefObject<HTMLElement | null>,
  source: Source | null,
  putBack: (form: HTMLFormElement, source: Source) => void,
): void {
  const write = useEffectEvent(putBack);
  useEffect(() => {
    if (source === null) return;
    const root = container.current;
    const form = root instanceof HTMLFormElement ? root : root?.querySelector("form");
    if (form) write(form, source);
  }, [container, source]);
}
