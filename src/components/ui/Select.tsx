"use client";

import { type ComponentProps, useImperativeHandle, useLayoutEffect, useRef } from "react";

type SelectProps = Omit<ComponentProps<"select">, "multiple" | "value" | "defaultValue"> & {
  value?: string | number;
  defaultValue?: string | number;
};

/**
 * A `<select>` that still shows its own choice after a form action. React resets the form when the
 * action ends, and a native reset returns to the `selected` attribute, which React writes once: a
 * raw select falls back to its first option, or to the value it had before the save. A choice made
 * before hydration stands, as it does in a raw select.
 */
export function Select({ ref, children, ...props }: SelectProps) {
  const element = useRef<HTMLSelectElement>(null);
  useImperativeHandle(ref, () => {
    if (!element.current) throw new Error("the select is mounted with its ref");
    return element.current;
  });
  const drawn = useRef(false);
  const { value, defaultValue } = props;
  useLayoutEffect(() => {
    const select = element.current;
    if (!select) return;
    const chosen = (value ?? defaultValue)?.toString();
    if (chosen === undefined) return;
    const options = [...select.options];
    const shown = select.value;
    const untouched =
      shown === (options.find((option) => option.defaultSelected) ?? options[0])?.value;
    for (const option of options) option.defaultSelected = option.value === chosen;
    const held = value !== undefined && drawn.current;
    drawn.current = true;
    const wanted = held || untouched ? chosen : shown;
    if (options.some((option) => option.value === wanted)) select.value = wanted;
  });
  return (
    <select ref={element} {...props}>
      {children}
    </select>
  );
}
