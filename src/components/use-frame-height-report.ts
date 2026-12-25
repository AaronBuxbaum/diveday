"use client";

import { useEffect } from "react";

/** Posts this document's height to the page that frames it, now and on every resize; 0, once, when `empty`. */
export function useFrameHeightReport(empty: boolean): void {
  useEffect(() => {
    if (window.parent === window) return;
    const report = () => {
      window.parent.postMessage(
        { type: "diveday:height", height: empty ? 0 : document.documentElement.scrollHeight },
        "*",
      );
    };
    report();
    if (empty) return;
    const observer = new ResizeObserver(report);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, [empty]);
}
