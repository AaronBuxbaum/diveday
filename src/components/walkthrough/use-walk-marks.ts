"use client";

import { type RefObject, useEffect } from "react";
import { markWalkBeat, type WalkBeat, walkList } from "./walk-list";

/** Marks the server-drawn list inside `rootRef` as a walk, and the current beat's item and screen in it. */
export function useWalkMarks(rootRef: RefObject<HTMLElement | null>, beat: WalkBeat | undefined) {
  useEffect(() => {
    walkList(rootRef.current)?.setAttribute("data-walk", "");
  }, [rootRef]);

  useEffect(() => {
    const list = walkList(rootRef.current);
    if (!list || !beat) return;
    const before = list.getBoundingClientRect().height;
    // The new beat starts on its first screen: set that now, so the height measured below is the
    // one the slide will have (the old phase's grown and shrunk rows would make it jump after).
    list.setAttribute("data-walk-phase", "before");
    markWalkBeat(list, beat);
    // Slides differ in height, and the page under them would jump by the difference (a phone has no
    // anchoring to hide it).
    const after = list.getBoundingClientRect().height;
    if (
      before > 0 &&
      Math.abs(after - before) > 1 &&
      !window.matchMedia("(prefers-reduced-motion: reduce)").matches &&
      typeof list.animate === "function"
    ) {
      list.animate(
        [
          { height: `${before}px`, overflow: "hidden" },
          { height: `${after}px`, overflow: "hidden" },
        ],
        { duration: 240, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
    }
  }, [rootRef, beat]);
}
