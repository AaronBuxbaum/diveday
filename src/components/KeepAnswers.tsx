"use client";

import { useEffect, useRef } from "react";

/**
 * Mounted inside a server-drawn form that leaves the page once it is accepted: whatever still
 * stands after an answer was refused, so the reset React does when an action ends is called off.
 */
export function KeepAnswers() {
  const anchor = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const form = anchor.current?.closest("form");
    if (!form) return;
    const keep = (event: Event) => event.preventDefault();
    form.addEventListener("reset", keep);
    return () => form.removeEventListener("reset", keep);
  }, []);
  return <span ref={anchor} hidden />;
}
