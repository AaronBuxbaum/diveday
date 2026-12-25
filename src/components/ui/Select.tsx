"use client";

import { type ComponentProps, useImperativeHandle, useLayoutEffect, useRef } from "react";
import { useHydrated } from "@/components/use-hydrated";

type SelectProps = Omit<ComponentProps<"select">, "multiple" | "value" | "defaultValue"> & {
  value?: string | number;
  defaultValue?: string | number;
};

/**
 * A `<select>` that still shows its own choice after a form action. React resets the form when the
 * action ends, and a native reset returns to the `selected` attribute, which React writes once: a
 * raw select falls back to its first option, or to the value it had before the save. A choice made
 * before hydration stands, and a holder hears of it. A choice withdrawn from the list gives way to
 * the default, where a browser would move to the next one.
 */
export function Select({ ref, children, ...props }: SelectProps) {
  const element = useRef<HTMLSelectElement>(null);
  useImperativeHandle(ref, () => {
    if (!element.current) throw new Error("the select is mounted with its ref");
    return element.current;
  });
  const hydrated = useHydrated();
  const lastShown = useRef<string | null>(null);
  const { value, defaultValue, onChange } = props;
  useLayoutEffect(() => {
    const select = element.current;
    if (!select) return;
    const options = [...select.options];
    const offers = (answer: string) => options.some((option) => option.value === answer);
    const start = (options.find((option) => option.defaultSelected) ?? options[0])?.value;
    const chosen = (value ?? defaultValue)?.toString() ?? start;
    if (chosen === undefined) return;
    const shown = select.value;
    const waking = lastShown.current === null && !hydrated;
    const withdrawn = lastShown.current !== null && !offers(lastShown.current);
    if (value !== undefined || defaultValue !== undefined) {
      for (const option of options) option.defaultSelected = option.value === chosen;
    }
    const keepsPick = value === undefined ? shown !== start && !withdrawn : waking;
    const wanted = keepsPick ? shown : chosen;
    if (offers(wanted)) select.value = wanted;
    else if (withdrawn && start !== undefined) select.value = start;
    if (!withdrawn || value === undefined) lastShown.current = select.value;
    if (waking && value !== undefined && offers(chosen) && shown !== chosen) {
      select.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  return (
    <select
      ref={element}
      {...props}
      onChange={(event) => {
        lastShown.current = event.currentTarget.value;
        onChange?.(event);
      }}
    >
      {children}
    </select>
  );
}
