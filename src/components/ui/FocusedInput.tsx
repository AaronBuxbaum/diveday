"use client";

import type { ComponentProps } from "react";

const focus = (field: HTMLInputElement | null) => field?.focus();

/** The next thing a form just asked for, focused as it appears. Never a page's first field. */
export function FocusedInput(props: Omit<ComponentProps<"input">, "ref">) {
  return <input ref={focus} {...props} />;
}
