"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef } from "react";

/**
 * Re-reads the page once per answered action, and puts it back where it was when the returned
 * `keepScroll` ran. Next keeps the scroll on a refresh, but some browsers reset it for a moment
 * while the tree is replaced. An action whose own answer already took this component off the page
 * does neither, so a list the reader has since scrolled stays put.
 */
export function useRefreshKeepingScroll(answered: object | null): () => void {
  const router = useRouter();
  const top = useRef(0);
  useEffect(() => {
    if (!answered) return;
    router.refresh();
    window.requestAnimationFrame(() => window.scrollTo({ top: top.current, behavior: "auto" }));
  }, [answered, router]);
  return useCallback(() => {
    top.current = window.scrollY;
  }, []);
}
