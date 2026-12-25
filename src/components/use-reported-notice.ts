"use client";

import { useEffect } from "react";

/** Tells the frame around this part what it has to say, and `null` once it leaves. */
export function useReportedNotice(
  report: ((notice: string | null) => void) | undefined,
  notice: string | null,
): void {
  useEffect(() => {
    report?.(notice);
    return () => report?.(null);
  }, [notice, report]);
}
