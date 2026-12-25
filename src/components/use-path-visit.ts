"use client";

import { useEffect, useEffectEvent } from "react";

/** Calls `onVisit` on arrival and on every navigation; `stillHere()` turns false once the reader leaves that path. */
export function usePathVisit(
  pathname: string | null,
  onVisit: (pathname: string, stillHere: () => boolean) => void,
): void {
  const visit = useEffectEvent(onVisit);
  useEffect(() => {
    if (!pathname) return;
    let here = true;
    visit(pathname, () => here);
    return () => {
      here = false;
    };
  }, [pathname]);
}
