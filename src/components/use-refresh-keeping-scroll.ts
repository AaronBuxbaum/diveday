"use client";

import { useRouter } from "next/navigation";
import { useCallback, useRef } from "react";

export function useRefreshKeepingScroll() {
  const router = useRouter();
  const top = useRef(0);
  const keepScroll = useCallback(() => {
    top.current = window.scrollY;
  }, []);
  const refresh = useCallback(() => {
    router.refresh();
    window.requestAnimationFrame(() => window.scrollTo({ top: top.current, behavior: "auto" }));
  }, [router]);
  return { keepScroll, refresh };
}
