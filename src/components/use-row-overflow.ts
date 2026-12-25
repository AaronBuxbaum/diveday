"use client";

import { type RefObject, useLayoutEffect, useRef, useState } from "react";

/**
 * True while `lead` and the unwrapped `rest` are together wider than `row`, measured before paint
 * and on every resize. `rest` keeps its last natural width while `unfolded`, when it is laid out
 * as something else.
 */
export function useRowOverflow({
  row,
  lead,
  rest,
  unfolded,
}: {
  row: RefObject<HTMLElement | null>;
  lead: RefObject<HTMLElement | null>;
  rest: RefObject<HTMLElement | null>;
  unfolded: boolean;
}): boolean {
  const [overflow, setOverflow] = useState(false);
  const naturalWidth = useRef(0);
  useLayoutEffect(() => {
    const measure = () => {
      if (!row.current || !lead.current || !rest.current) return;
      if (!unfolded) naturalWidth.current = rest.current.scrollWidth;
      const gap = Number.parseFloat(getComputedStyle(row.current).columnGap) || 0;
      setOverflow(lead.current.offsetWidth + gap + naturalWidth.current > row.current.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const part of [row, lead, rest]) if (part.current) observer.observe(part.current);
    return () => observer.disconnect();
  }, [row, lead, rest, unfolded]);
  return overflow;
}
