"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";
import { applyFormFields } from "./apply-form-fields";

/**
 * Types `fields` into the form around `anchor`, once for each new `fields` object, after the render
 * that brought it is on the page: a form that grows rows for what it was sent can hand over the
 * rows and their values together.
 */
export function useFillForm(
  anchor: RefObject<HTMLElement | null>,
  fields: Record<string, string> | null,
  { unless, onFilled }: { unless?: () => boolean; onFilled?: () => void } = {},
): void {
  const fill = useEffectEvent((form: HTMLFormElement, values: Record<string, string>) => {
    if (unless?.()) return;
    applyFormFields(form, values);
    onFilled?.();
  });
  useEffect(() => {
    const form = anchor.current?.closest("form");
    if (fields && form) fill(form, fields);
  }, [anchor, fields]);
}
