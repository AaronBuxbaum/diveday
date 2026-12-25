"use client";

import { type RefObject, useEffect } from "react";
import { applyFormFields } from "./apply-form-fields";

/**
 * Types `fields` into the form around `anchor`, once for each new `fields` object, after the render
 * that brought it is on the page: a form that grows rows for what it was sent can hand over the
 * rows and their values together.
 */
export function useFillForm(
  anchor: RefObject<HTMLElement | null>,
  fields: Record<string, string> | null,
): void {
  useEffect(() => {
    const form = fields && anchor.current?.closest("form");
    if (form) applyFormFields(form, fields);
  }, [anchor, fields]);
}
