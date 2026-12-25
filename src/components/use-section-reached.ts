"use client";

import { type RefObject, useEffect, useState } from "react";

/**
 * Whether the reader has got to a section inside `ref`: any of it has been on screen, or focus has
 * landed on one of its fields, which is all a browser without the observer has. Never goes back.
 */
export function useSectionReached(
  ref: RefObject<HTMLElement | null>,
  { sectionId, fieldPrefix, initial }: { sectionId: string; fieldPrefix: string; initial: boolean },
): [reached: boolean, reach: () => void] {
  const [reached, setReached] = useState(initial);
  useEffect(() => {
    const container = ref.current;
    if (reached || !container) return;
    const onFocus = (event: FocusEvent) => {
      const { target } = event;
      if (target instanceof HTMLInputElement && target.name.startsWith(fieldPrefix)) {
        setReached(true);
      }
    };
    container.addEventListener("focusin", onFocus);
    const section = container.querySelector(`#${sectionId}`);
    const observer =
      section && typeof IntersectionObserver !== "undefined"
        ? new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) setReached(true);
          })
        : null;
    if (section) observer?.observe(section);
    return () => {
      container.removeEventListener("focusin", onFocus);
      observer?.disconnect();
    };
  }, [ref, sectionId, fieldPrefix, reached]);
  return [reached, () => setReached(true)];
}
