"use client";

import { type RefObject, useLayoutEffect } from "react";

type SubmittedValues = Record<string, string[] | undefined>;

function restore(field: Element, values: SubmittedValues) {
  if (field instanceof HTMLInputElement && (field.type === "checkbox" || field.type === "radio")) {
    // A checkbox posts only when checked, so absence *is* the value: an unchecked box has to come
    // back unchecked, not left as the page rendered it.
    field.checked = (values[field.name] ?? []).includes(field.value);
    return;
  }
  if (
    field instanceof HTMLInputElement ||
    field instanceof HTMLTextAreaElement ||
    field instanceof HTMLSelectElement
  ) {
    field.value = values[field.name]?.[0] ?? "";
  }
}

/**
 * Puts a refused submission's values back on the controls they came from once React has reset the
 * form, and opens the disclosure that holds the field to fix.
 */
export function useRefusedValues(
  formRef: RefObject<HTMLFormElement | null>,
  refusal: { values?: SubmittedValues },
  sectionId: string | undefined,
): void {
  useLayoutEffect(() => {
    const form = formRef.current;
    if (!form || !refusal.values) return;
    for (const field of Array.from(form.elements)) restore(field, refusal.values);
    const details = sectionId ? document.getElementById(sectionId) : null;
    if (details instanceof HTMLDetailsElement) details.open = true;
  }, [formRef, refusal, sectionId]);
}
