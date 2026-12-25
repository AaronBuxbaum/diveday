"use client";

import type { ComponentPropsWithoutRef } from "react";

/** Only from the page itself: a reader who has already moved to another control stays there. */
function focusUnlessElsewhere(input: HTMLInputElement | null) {
  if (input && document.activeElement === document.body) input.focus();
}

/** The one field a step the reader asked for is waiting on, ready to be typed into. */
export function InputFocusedOnArrival(props: ComponentPropsWithoutRef<"input">) {
  return <input {...props} ref={focusUnlessElsewhere} />;
}
