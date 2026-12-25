"use client";

import { useEffect, useRef, useState } from "react";

/** Whether the frame drawn for `frameKey` has finished loading, one that beat hydration included. */
export function useFrameLoaded(frameKey: string, frameUrl: string | null) {
  const [loadedFrame, setLoadedFrame] = useState<string | null>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  // A same-origin frame can finish before this Client Component hydrates,
  // before React has attached its onLoad handler. Check once after hydration
  // and listen natively for loads that finish after the effect runs.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !frameUrl) return;
    const expectedPath = new URL(frameUrl, window.location.href).pathname;
    const markLoaded = () => {
      try {
        const document = frame.contentDocument;
        if (
          document?.readyState === "complete" &&
          new URL(document.URL).pathname === expectedPath
        ) {
          setLoadedFrame(frameKey);
        }
      } catch {
        // Cross-origin frames keep using the onLoad event below.
      }
    };
    markLoaded();
    frame.addEventListener("load", markLoaded);
    return () => frame.removeEventListener("load", markLoaded);
  }, [frameKey, frameUrl]);
  return {
    frameRef,
    loaded: loadedFrame === frameKey,
    onLoad: () => setLoadedFrame(frameKey),
  };
}
