"use client";

import { type RefObject, useEffect, useEffectEvent } from "react";

/** Reads named text fields elsewhere in the anchor's form: once on mount, then as each is typed in. */
export function useFormFieldInput(
  anchor: RefObject<HTMLElement | null>,
  names: readonly string[],
  onRead: (values: readonly string[], form: HTMLFormElement, typed: boolean) => void,
): void {
  const read = useEffectEvent(onRead);
  const joined = names.join(" ");
  useEffect(() => {
    const form = anchor.current?.closest("form");
    if (!form) return;
    const fields = joined
      .split(" ")
      .map((name) => form.elements.namedItem(name))
      .filter((field) => field instanceof HTMLInputElement);
    if (fields.length !== joined.split(" ").length) return;
    const values = () => fields.map((field) => field.value);
    const onInput = () => read(values(), form, true);
    read(values(), form, false);
    for (const field of fields) field.addEventListener("input", onInput);
    return () => {
      for (const field of fields) field.removeEventListener("input", onInput);
    };
  }, [anchor, joined]);
}
