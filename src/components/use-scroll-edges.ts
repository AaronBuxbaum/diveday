"use client";

import { type RefObject, useEffect, useState } from "react";

const AT_REST = { below: false, start: false, end: false };

/** Which edges of a scrolling box still have content past them. */
export function useScrollEdges(scrollerRef: RefObject<HTMLElement | null>): typeof AT_REST {
  const [edges, setEdges] = useState(AT_REST);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const measure = () => {
      const below = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 1;
      // `scrollLeft` runs negative in a right-to-left box; its size is what counts.
      const travelled = Math.abs(scroller.scrollLeft);
      const start = travelled > 1;
      const end = scroller.scrollWidth - travelled - scroller.clientWidth > 1;
      setEdges((was) =>
        was.below === below && was.start === start && was.end === end ? was : { below, start, end },
      );
    };
    measure();
    scroller.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    if (scroller.firstElementChild) observer?.observe(scroller.firstElementChild);
    return () => {
      scroller.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [scrollerRef]);
  return edges;
}
