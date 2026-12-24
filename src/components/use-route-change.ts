"use client";

import { usePathname } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";

/** Runs `onArrive` after each change of pathname, never for the first page; its cleanup runs on the next. */
export function useRouteChange(onArrive: () => (() => void) | undefined): void {
  const pathname = usePathname();
  const previous = useRef<string | null>(null);
  const arrive = useEffectEvent(onArrive);

  useEffect(() => {
    const from = previous.current;
    previous.current = pathname;
    if (from === null || from === pathname) return;
    return arrive();
  }, [pathname]);
}
